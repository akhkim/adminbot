import { describe, expect, it, vi } from "vitest";
import {
  type AdminBotStoredProposal,
  adminBotAdminOwnedProfileFields,
  adminBotMemberAnswerableProfileFields,
  adminBotSlackActivityOf,
  redactConfidentialMemberFields,
  adminBotProjectChannelName,
} from "../contracts/actions.js";
import { DEADLINE_VENUES } from "../workflows/deadlines/generated/dataset.js";
import { AdminBotMemoryStore, AdminBotService, payloadHash } from "./service.js";

function unwrap<T>(
  result: { ok: true; payload: T } | { ok: false; error: { message: string } },
): T {
  if (!result.ok) {
    throw new Error(result.error.message);
  }
  return result.payload;
}

function completeMember(
  fields: { id: string; privilege_level: string } & Partial<
    Parameters<AdminBotService["upsertLabMember"]>[0]
  >,
) {
  return {
    // On the nudge list: these fixtures exist to be chased, and the list is opt-in (see
    // adminBotReceivesNudges). A member without it is silent by design, which is a different test.
    receives_nudges: true,
    name: `Complete ${fields.id}`,
    slack_user_id: `U-${fields.id}`,
    arr_reviewer_qualified: false,
    calendar_email: "complete@gmail.com",
    location: "Toronto",
    research_topics: ["nlp"],
    correspondence_email: "complete@cs.toronto.edu",
    whatsapp: "(+1) 555 0100",
    joined_month: "2026-03",
    affiliation: "University of Toronto",
    hours_per_week: 20,
    graduated_month: "2027-06",
    next_position: "Considering research positions",
    github_url: "https://github.com/complete",
    twitter_url: "https://x.com/complete",
    personal_website: "https://example.com/complete",
    linkedin_url: "https://www.linkedin.com/in/complete",
    linkedin_urn: "ACoAAB1234567",
    cv_url: "https://example.com/cv.pdf",
    one_on_one_folder_url: "https://drive.google.com/drive/folders/complete",
    intake_form_url: "https://docs.google.com/forms/d/e/complete/viewform",
    openreview_id: "~Complete_Member1",
    ...fields,
  } as Parameters<AdminBotService["upsertLabMember"]>[0];
}

describe("AdminBotService pre-registration nudges", () => {
  // Sunday 18:00 Toronto: 15.5 hours before the Monday 09:30 meeting, inside the window.
  const sunday = "2026-08-23T22:00:00.000Z";
  const thursday = "2026-08-20T15:00:00.000Z";

  function lab() {
    const executor = { execute: vi.fn(async () => ({ handled: true })) };
    const service = new AdminBotService(undefined, { executor });
    // batch 1, not a full member -- addressable by batch alone.
    unwrap(
      service.upsertLabMember({
        receives_nudges: true,
        id: "batched",
        name: "Batched Person",
        slack_user_id: "U1",
        privilege_level: "external_collaborator",
        member_type: "coauthor-major",
        test_onboard_batch: 1,
      }),
    );
    // full in the spreadsheet's own column, no batch -- batch 3 by the rule.
    unwrap(
      service.upsertLabMember({
        receives_nudges: true,
        id: "full",
        name: "Full Member",
        slack_user_id: "U2",
        privilege_level: "member",
        member_type: "full, coauthor-minor",
        email: "full@cs.toronto.edu",
      }),
    );
    // The case that made this rule wrong the first time: the roster calls a visiting professor a
    // `member`, and the spreadsheet calls them external-prof. Not the lab's own people, no batch,
    // never addressed.
    unwrap(
      service.upsertLabMember({
        receives_nudges: true,
        id: "untouched",
        name: "Visiting Professor",
        slack_user_id: "U3",
        privilege_level: "member",
        member_type: "external-prof",
        email: "prof@cs.toronto.edu",
      }),
    );
    return service;
  }

  function paperFor(service: AdminBotService, id: string, memberId: string, targets?: string) {
    unwrap(
      service.upsertPaper({
        id,
        title: `Paper ${id}`,
        authors: [],
        author_links: [{ name: "Author", member_id: memberId }],
        current_step: "brainstorming_docs",
        ...(targets ? { artifacts: { venue_targets: targets } } : {}),
      }),
    );
  }

  const iclr = JSON.stringify([{ venue_id: "iclr2027_paper", label: "ICLR 2027", confidence: 80 }]);

  it("asks batch members and full members, and leaves everybody else alone", () => {
    const service = lab();
    paperFor(service, "p-batched", "batched");
    paperFor(service, "p-full", "full");
    paperFor(service, "p-untouched", "untouched");
    const { missing } = unwrap(service.collectPreRegistrationNudges({ nowIso: sunday }));
    expect(missing.map((row) => row.member_id).toSorted()).toEqual(["batched", "full"]);
  });

  it("separates who has nothing registered from who has some of it done", () => {
    const service = lab();
    // Nothing aimed at ICLR.
    paperFor(service, "p1", "batched");
    // One registered, one not.
    paperFor(service, "p2", "full", iclr);
    paperFor(service, "p3", "full");
    const result = unwrap(service.collectPreRegistrationNudges({ nowIso: sunday }));
    expect(result.missing.map((row) => row.member_id)).toEqual(["batched"]);
    expect(result.stale).toEqual([
      { member_id: "full", name: "Full Member", registered: 1, unregistered: 1 },
    ]);
  });

  it("says nothing to somebody whose papers are all registered", () => {
    const service = lab();
    paperFor(service, "p2", "full", iclr);
    const result = unwrap(service.collectPreRegistrationNudges({ nowIso: sunday }));
    expect(result.missing).toEqual([]);
    expect(result.stale).toEqual([]);
  });

  it("sends only inside the twenty-hour window", async () => {
    const service = lab();
    paperFor(service, "p1", "batched");
    const early = unwrap(await service.sendPreRegistrationNudges("cron", { nowIso: thursday }));
    expect(early.created).toEqual([]);
    expect(early.skipped_reason).toContain("20 hours");

    const due = unwrap(await service.sendPreRegistrationNudges("cron", { nowIso: sunday }));
    expect(due.asked).toEqual(["batched"]);
    const message = (due.created[0]?.proposed_payload as { message?: string })?.message ?? "";
    // The deadline leads and the consequence is concrete -- a bare instruction reads as paperwork.
    expect(message).toContain("before tomorrow's 9:30 group meeting");
    expect(message).toContain("plans *around*");
    expect(message).toContain("ICLR");
  });

  it("tells somebody with a partial list about the rest, not about ICLR again", async () => {
    const service = lab();
    paperFor(service, "p2", "full", iclr);
    paperFor(service, "p3", "full");
    const sent = unwrap(await service.sendPreRegistrationNudges("cron", { nowIso: sunday }));
    expect(sent.asked).toEqual(["full"]);
    const message = (sent.created[0]?.proposed_payload as { message?: string })?.message ?? "";
    expect(message).toContain("thanks for registering");
    expect(message).toContain("one other active paper");
  });

  it("asks once per meeting however often the job runs", async () => {
    const service = lab();
    paperFor(service, "p1", "batched");
    const first = unwrap(await service.sendPreRegistrationNudges("cron", { nowIso: sunday }));
    expect(first.asked).toEqual(["batched"]);
    const second = unwrap(
      await service.sendPreRegistrationNudges("cron", { nowIso: "2026-08-23T23:00:00.000Z" }),
    );
    expect(second.asked).toEqual([]);
    expect(second.created).toEqual([]);
  });

  it("stores the meeting schedule, so moving the meeting actually moves the reminder", () => {
    // Regression: these were declared on the settings type but not accepted by updateSettings, so
    // a write returned 200 and changed nothing -- the reminder kept using the compiled default.
    const service = lab();
    unwrap(
      service.updateSettings({
        group_meeting_weekday: 2,
        group_meeting_time: "14:00",
        group_meeting_timezone: "Europe/Zurich",
      }),
    );
    const stored = unwrap(service.getSettings());
    expect(stored).toMatchObject({
      group_meeting_weekday: 2,
      group_meeting_time: "14:00",
      group_meeting_timezone: "Europe/Zurich",
    });
    // And the window follows it: Sunday is no longer the run-up to anything.
    expect(unwrap(service.collectPreRegistrationNudges({ nowIso: sunday })).due).toBe(false);
  });

  it("refuses a schedule it cannot read rather than falling back to the default", () => {
    const service = lab();
    expect(service.updateSettings({ group_meeting_time: "half nine" })).toMatchObject({
      ok: false,
      status: 400,
    });
    expect(service.updateSettings({ group_meeting_weekday: 9 })).toMatchObject({
      ok: false,
      status: 400,
    });
    expect(service.updateSettings({ group_meeting_timezone: "Mars/Olympus" })).toMatchObject({
      ok: false,
      status: 400,
    });
  });

  it("does not treat a roster `member` as a full member", () => {
    // The defect this rule replaced: privilege_level is `member` for nearly everyone the lab has
    // ever collaborated with, so reading it as "full member" swept in alumni, one-paper coauthors
    // and visiting professors -- 47 of 77 people on the real roster.
    const service = lab();
    paperFor(service, "p-prof", "untouched");
    const result = unwrap(service.collectPreRegistrationNudges({ nowIso: sunday }));
    expect(result.missing.map((row) => row.member_id)).toEqual([]);
  });

  it("reads the Member Type column the way the spreadsheet writes it", () => {
    const service = lab();
    // "full, coauthor-minor" is full; "alumni, coauthor-major" is not.
    unwrap(
      service.upsertLabMember({
        receives_nudges: true,
        id: "alum",
        name: "Former Member",
        slack_user_id: "U8",
        privilege_level: "member",
        member_type: "alumni, coauthor-major",
        email: "alum@cs.toronto.edu",
      }),
    );
    paperFor(service, "p-full", "full");
    paperFor(service, "p-alum", "alum");
    const result = unwrap(service.collectPreRegistrationNudges({ nowIso: sunday }));
    expect(result.missing.map((row) => row.member_id)).toEqual(["full"]);
  });

  it("keeps alumni out even when the sheet still gives them a batch", () => {
    // Three real rows look like this: batch 2 or 3 from a term they were here for, alumni now.
    // The batch outlives the person's time in the lab, so it cannot be the last word.
    const service = lab();
    unwrap(
      service.upsertLabMember({
        receives_nudges: true,
        id: "left-but-batched",
        name: "Left But Batched",
        slack_user_id: "U7",
        privilege_level: "member",
        member_type: "alumni",
        test_onboard_batch: 3,
        email: "left@cs.toronto.edu",
      }),
    );
    paperFor(service, "p-left", "left-but-batched");
    paperFor(service, "p-batched", "batched");
    const result = unwrap(service.collectPreRegistrationNudges({ nowIso: sunday }));
    expect(result.missing.map((row) => row.member_id)).toEqual(["batched"]);
  });

  it("leaves the head professor out of it, and says so", () => {
    const service = lab();
    unwrap(
      service.upsertLabMember({
        receives_nudges: true,
        id: "pi",
        name: "The PI",
        slack_user_id: "U9",
        privilege_level: "admin",
        // The spreadsheet calls the PI "full", so she is addressable and the exemption is what
        // keeps her out -- not an accident of the audience rule.
        member_type: "full",
        email: "pi@cs.toronto.edu",
      }),
    );
    unwrap(service.updateSettings({ head_professor_member_id: "pi" }));
    paperFor(service, "p-pi", "pi");
    paperFor(service, "p-batched", "batched");

    const result = unwrap(service.collectPreRegistrationNudges({ nowIso: sunday }));
    // On nearly every paper as supervisor rather than as the person who would register it.
    expect(result.missing.map((row) => row.member_id)).toEqual(["batched"]);
    expect(result.excluded).toEqual(["pi"]);
    expect(result.head_professor_configured).toBe(true);
  });

  it("says nobody is exempt when no head professor is configured", () => {
    // The exemption is keyed on a settings field, and an unset field would make it silently do
    // nothing. The preview has to distinguish "chose not to exempt" from "did not notice".
    const service = lab();
    paperFor(service, "p1", "batched");
    const result = unwrap(service.collectPreRegistrationNudges({ nowIso: sunday }));
    expect(result.excluded).toEqual([]);
    expect(result.head_professor_configured).toBe(false);
  });

  it("ignores a rejected paper -- it is not a plan", () => {
    const service = lab();
    unwrap(
      service.upsertPaper({
        id: "rejected",
        title: "Rejected",
        authors: [],
        author_links: [{ name: "Author", member_id: "batched" }],
        current_step: "brainstorming_docs",
        venue_decision: "reject",
      }),
    );
    expect(unwrap(service.collectPreRegistrationNudges({ nowIso: sunday })).missing).toEqual([]);
  });
});

describe("AdminBotService paper coauthors", () => {
  function lab() {
    const service = new AdminBotService();
    for (const [id, name, email] of [
      ["joeun-yook", "Joeun Yook", "yookjoeu@cs.toronto.edu"],
      // The roster refuses a non-@cs.toronto.edu address at member level, so the fixture uses the
      // institutional ones -- which is what these three have in the real roster anyway.
      ["andrew-kim", "Andrew Kim", "akim@cs.toronto.edu"],
      ["zhijing-jin", "Zhijing Jin", "zjin@cs.toronto.edu"],
    ] as const) {
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id,
          name,
          email,
          privilege_level: "member",
        }),
      );
    }
    return service;
  }

  // The whole point: Joeun files it, everybody on it sees it.
  it("shows a paper to every coauthor, not just whoever filed it", () => {
    const service = lab();
    unwrap(
      service.upsertOwnPaper("joeun-yook", {
        id: "adminbot",
        title: "AdminBot",
        authors: ["Joeun Yook*", "Andrew Kim", "Zhijing Jin"],
        current_step: "brainstorming_docs",
      }),
    );
    // Ownership is what lets somebody write to the paper and read its credentials. Reading the
    // cycle at all is open to any signed-in member -- it is `entitled` inside it that is gated, so
    // asserting on `ok` here would pass for a stranger too.
    for (const memberId of ["joeun-yook", "andrew-kim", "zhijing-jin"]) {
      expect(
        service.upsertOwnPaper(memberId, { id: "adminbot", title: "AdminBot" }).ok,
        `${memberId} should own this paper`,
      ).toBe(true);
    }
    const stored = unwrap(service.listPapers()).papers.find((paper) => paper.id === "adminbot");
    expect(stored?.author_links).toEqual([
      { name: "Joeun Yook*", member_id: "joeun-yook" },
      { name: "Andrew Kim", member_id: "andrew-kim" },
      { name: "Zhijing Jin", member_id: "zhijing-jin" },
    ]);
  });

  it("lets a coauthor edit the paper they were added to", () => {
    const service = lab();
    unwrap(
      service.upsertOwnPaper("joeun-yook", {
        id: "adminbot",
        title: "AdminBot",
        authors: ["Joeun Yook", "Andrew Kim"],
        current_step: "brainstorming_docs",
      }),
    );
    // Andrew never filed it and is not the first author, but it is his paper too.
    expect(
      service.upsertOwnPaper("andrew-kim", { id: "adminbot", title: "AdminBot v2" }),
    ).toMatchObject({ ok: true });
    // Somebody who is not on it still cannot.
    unwrap(service.upsertLabMember({ receives_nudges: true, id: "stranger", name: "Stranger" }));
    expect(service.upsertOwnPaper("stranger", { id: "adminbot", title: "Mine now" })).toMatchObject(
      { ok: false },
    );
  });

  // A project is renamed as the work finds its shape, so the three answers the create form insists
  // on have to stay editable afterwards. The service already allowed this; nothing exercised it.
  it("lets an author revise the title, short name and start date after filing", () => {
    const service = lab();
    unwrap(
      service.upsertOwnPaper("joeun-yook", {
        id: "adminbot",
        title: "AdminBot",
        alias: "adminbot",
        started_on: "2026-01-15",
        authors: ["Joeun Yook", "Andrew Kim"],
        current_step: "brainstorming_docs",
      }),
    );

    unwrap(
      service.upsertOwnPaper("andrew-kim", {
        id: "adminbot",
        title: "AdminBot, revisited",
        alias: "adminbot-two",
        started_on: "2026-02-01",
      }),
    );
    const revised = unwrap(service.listPapers()).papers.find((paper) => paper.id === "adminbot");
    expect(revised).toMatchObject({
      title: "AdminBot, revisited",
      alias: "adminbot-two",
      started_on: "2026-02-01",
    });

    // Blank clears the alias rather than failing validation -- the record allows a project with no
    // channel name, and the card's editor sends "" for exactly that.
    unwrap(
      service.upsertOwnPaper("andrew-kim", {
        id: "adminbot",
        title: "AdminBot, revisited",
        alias: "",
      }),
    );
    expect(
      unwrap(service.listPapers()).papers.find((paper) => paper.id === "adminbot")?.alias,
    ).toBeUndefined();

    // A short name Slack could not take is still refused, on the edit path as on the create one.
    expect(
      service.upsertOwnPaper("andrew-kim", {
        id: "adminbot",
        title: "AdminBot, revisited",
        alias: "Bob's Project",
      }),
    ).toMatchObject({ ok: false });
  });

  it("persists an author's corrected target conference year", () => {
    const service = lab();
    unwrap(
      service.upsertOwnPaper("joeun-yook", {
        id: "icml-year",
        title: "Synthetic ICML paper",
        authors: ["Joeun Yook"],
        current_step: "brainstorming_docs",
        venue: "ICML 2027",
      }),
    );
    unwrap(service.upsertOwnPaper("joeun-yook", { id: "icml-year", venue: "ICML 2026" }));
    expect(
      unwrap(service.listPapers()).papers.find((paper) => paper.id === "icml-year")?.venue,
    ).toBe("ICML 2026");
    unwrap(service.upsertOwnPaper("joeun-yook", { id: "icml-year", venue: "" }));
    expect(
      unwrap(service.listPapers()).papers.find((paper) => paper.id === "icml-year")?.venue,
    ).toBe("");
  });

  // The bulk grid writes the same fields to the same row as the card. This is the service half of
  // that claim: everything the grid offers as editable has to survive a member write.
  it("stores every field the bulk grid can edit", () => {
    const service = lab();
    unwrap(
      service.upsertOwnPaper("joeun-yook", {
        id: "adminbot",
        title: "AdminBot",
        authors: ["Joeun Yook"],
        current_step: "brainstorming_docs",
      }),
    );

    unwrap(
      service.upsertOwnPaper("joeun-yook", {
        id: "adminbot",
        title: "AdminBot, renamed",
        alias: "adminbot",
        started_on: "2026-02-01",
        current_step: "overleaf_writing",
        venue: "ICLR 2027",
        author_roles: "Joeun writes, Andrew reviews",
        feedback_givers: ["Rahul Shrestha"],
        author_links: [{ name: "Joeun Yook", member_id: "joeun-yook" }, { name: "Someone New" }],
        artifacts: {
          topic: "causal abstraction",
          submission_url: "https://openreview.net/forum?id=abc",
          venue_targets: JSON.stringify([
            { venue_id: "iclr 2027", label: "ICLR 2027", confidence: 80 },
          ]),
        },
      }),
    );

    const stored = unwrap(service.listPapers()).papers.find((entry) => entry.id === "adminbot");
    expect(stored).toMatchObject({
      title: "AdminBot, renamed",
      alias: "adminbot",
      started_on: "2026-02-01",
      current_step: "overleaf_writing",
      venue: "ICLR 2027",
      author_roles: "Joeun writes, Andrew reviews",
      feedback_givers: ["Rahul Shrestha"],
    });
    expect(stored?.artifacts).toMatchObject({
      topic: "causal abstraction",
      submission_url: "https://openreview.net/forum?id=abc",
    });
    // The roster link the grid preserves has to survive the write, not just the UI merge.
    expect(stored?.author_links).toEqual([
      { name: "Joeun Yook", member_id: "joeun-yook" },
      { name: "Someone New" },
    ]);
  });

  // What the venue said is a fact the authors report, so an author may record it on their own
  // paper -- the card and the sheet both offer the control, and until #147 both got a 400 for it.
  // The workflow fields beside it stay privileged, which is the boundary this asserts.
  it("takes a venue decision from an author, and still refuses the workflow fields", () => {
    const service = lab();
    unwrap(
      service.upsertOwnPaper("joeun-yook", {
        id: "adminbot",
        title: "AdminBot",
        authors: ["Joeun Yook"],
        current_step: "brainstorming_docs",
      }),
    );
    // An acceptance needs an Overleaf link on file; see service.paper-slots.test.ts.
    unwrap(
      service.setPaperSlot({
        paperId: "adminbot",
        slot: "overleaf_share",
        input: { url: "https://www.overleaf.com/1234567890abcdefghijkl" },
        memberId: "joeun-yook",
        privileged: false,
      }),
    );
    const stored = unwrap(
      service.upsertOwnPaper("joeun-yook", { id: "adminbot", venue_decision: "accept" }),
    );
    expect(stored?.venue_decision).toBe("accept");
    // Not everything on the record travelled with it: who gets nudged, and which attempt this is,
    // are the paper flow's to set.
    expect(
      service.upsertOwnPaper("joeun-yook", {
        id: "adminbot",
        first_author_member_id: "joeun-yook",
      }),
    ).toMatchObject({ ok: false, status: 400 });
  });

  it("records an external coauthor and gives them nothing else", () => {
    const service = lab();
    unwrap(
      service.upsertOwnPaper("joeun-yook", {
        id: "adminbot",
        title: "AdminBot",
        current_step: "brainstorming_docs",
        authors: [],
        author_links: [
          { name: "Joeun Yook", member_id: "joeun-yook" },
          { name: "Bernhard Schölkopf", email: "bs@tue.mpg.de" },
        ],
      }),
    );
    const stored = unwrap(service.listPapers()).papers.find((paper) => paper.id === "adminbot");
    // On the paper, in the printed list...
    expect(stored?.authors).toEqual(["Joeun Yook", "Bernhard Schölkopf"]);
    expect(stored?.author_links?.[1]).toEqual({
      name: "Bernhard Schölkopf",
      email: "bs@tue.mpg.de",
    });
    // ...and nowhere else. No roster row was created for them.
    expect(unwrap(service.listLabMembers()).members.map((member) => member.id)).not.toContain(
      "bs@tue.mpg.de",
    );
    // And nothing chases them: the nudge walk only knows roster ids.
    const overview = unwrap(service.listPaperSlotOverview()).papers.find(
      (row) => row.paper_id === "adminbot",
    );
    expect(overview?.first_author_member_id).toBe("joeun-yook");
  });

  it("does not put a paper on the page of somebody who merely shares a name", () => {
    const service = lab();
    unwrap(service.upsertLabMember({ receives_nudges: true, id: "wei-one", name: "Wei Chen" }));
    unwrap(service.upsertLabMember({ receives_nudges: true, id: "wei-two", name: "Wei Chen" }));
    unwrap(
      service.upsertOwnPaper("joeun-yook", {
        id: "ambiguous",
        title: "Ambiguous",
        authors: ["Joeun Yook", "Wei Chen"],
        current_step: "brainstorming_docs",
      }),
    );
    const stored = unwrap(service.listPapers()).papers.find((paper) => paper.id === "ambiguous");
    // Left unlinked rather than guessed at -- the card asks somebody to pick.
    expect(stored?.author_links?.[1]).toEqual({ name: "Wei Chen" });
    // And neither Wei gets write access to a paper that might not be theirs.
    expect(service.upsertOwnPaper("wei-one", { id: "ambiguous", title: "Mine" }).ok).toBe(false);
    expect(service.upsertOwnPaper("wei-two", { id: "ambiguous", title: "Mine" }).ok).toBe(false);
  });

  it("backfills the back catalogue, and simulates unless told otherwise", () => {
    const service = lab();
    // A paper written before the picker: names only, no links.
    unwrap(
      service.upsertPaper({
        id: "old",
        title: "Old paper",
        authors: ["Andrew Kim", "Somebody External"],
        current_step: "brainstorming_docs",
      }),
    );
    // upsertPaper already links on write, so clear them to simulate a genuinely old row.
    const stored = unwrap(service.listPapers()).papers.find((paper) => paper.id === "old");
    expect(stored?.author_links).toBeDefined();

    const dry = unwrap(service.backfillPaperAuthorLinks({ actor: "andrew-kim" }));
    expect(dry.dry_run).toBe(true);
    expect(dry.papers_scanned).toBe(1);
    // The name nobody can place is reported rather than silently dropped.
    expect(dry.unresolved).toEqual([{ paper_id: "old", name: "Somebody External" }]);
  });
});

describe("AdminBotService weekly updates", () => {
  // A Sunday evening: the week being asked about is 17-23 Aug.
  const sunday = "2026-08-23T18:00:00.000Z";

  function labWithPaper() {
    const executor = { execute: vi.fn(async () => ({ handled: true })) };
    const service = new AdminBotService(undefined, { executor });
    unwrap(
      service.upsertLabMember({
        receives_nudges: true,
        id: "ada",
        name: "Ada Lovelace",
        slack_user_id: "U1",
      }),
    );
    unwrap(
      service.upsertLabMember({
        receives_nudges: true,
        id: "rahul",
        name: "Rahul Shrestha",
        slack_user_id: "U2",
      }),
    );
    unwrap(
      service.upsertPaper({
        id: "paper",
        title: "Causal agents",
        authors: ["Ada Lovelace", "Rahul Shrestha"],
        current_step: "brainstorming_docs",
      }),
    );
    return service;
  }

  it("files an entry under the week containing now, and replaces it on a rewrite", () => {
    const service = labWithPaper();
    unwrap(
      service.savePaperWeeklyUpdate({
        paperId: "paper",
        memberId: "ada",
        body: "  Ran the ablation.  ",
        nowIso: sunday,
      }),
    );
    unwrap(
      service.savePaperWeeklyUpdate({
        paperId: "paper",
        memberId: "ada",
        body: "Ran the ablation and wrote §5.",
        nowIso: sunday,
      }),
    );
    const { updates } = unwrap(service.listPaperWeeklyUpdates("paper"));
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({
      week_start: "2026-08-17",
      body: "Ran the ablation and wrote §5.",
    });
  });

  it("refuses an empty line rather than storing a blank week", () => {
    const service = labWithPaper();
    expect(
      service.savePaperWeeklyUpdate({ paperId: "paper", memberId: "ada", body: "   " }),
    ).toMatchObject({ ok: false, status: 400 });
    expect(
      service.savePaperWeeklyUpdate({ paperId: "nope", memberId: "ada", body: "x" }),
    ).toMatchObject({ ok: false, status: 404 });
  });

  it("asks every author who has not written, and nobody who has", async () => {
    const service = labWithPaper();
    unwrap(
      service.savePaperWeeklyUpdate({
        paperId: "paper",
        memberId: "ada",
        body: "Ran the ablation.",
        nowIso: sunday,
      }),
    );
    const gaps = unwrap(service.collectWeeklyUpdateGaps(sunday));
    expect(gaps.week_start).toBe("2026-08-17");
    expect(gaps.gaps).toEqual([
      { paper_id: "paper", paper_title: "Causal agents", member_id: "rahul" },
    ]);

    const sent = unwrap(await service.sendWeeklyUpdateNudges("cron", sunday));
    expect(sent.asked).toEqual(["rahul"]);
    const message = (sent.created[0]?.proposed_payload as { message?: string })?.message ?? "";
    expect(message).toContain("Causal agents");
    expect(message).toContain("17–23 Aug");
  });

  it("does not ask the same person twice for the same week", async () => {
    const service = labWithPaper();
    const first = unwrap(await service.sendWeeklyUpdateNudges("cron", sunday));
    expect(first.asked.sort()).toEqual(["ada", "rahul"]);
    // A crontab that fires hourly, a retry and a manual press all collapse into one nudge.
    const second = unwrap(await service.sendWeeklyUpdateNudges("cron", sunday));
    expect(second.asked).toEqual([]);
    expect(second.created).toEqual([]);
    // Next week is a new question.
    const nextWeek = unwrap(
      await service.sendWeeklyUpdateNudges("cron", "2026-08-30T18:00:00.000Z"),
    );
    expect(nextWeek.asked.sort()).toEqual(["ada", "rahul"]);
  });

  it("leaves a rejected paper alone -- nobody owes a week on a paper that is not running", async () => {
    const service = labWithPaper();
    unwrap(
      service.upsertPaper({
        id: "paper",
        title: "Causal agents",
        authors: ["Ada Lovelace", "Rahul Shrestha"],
        current_step: "brainstorming_docs",
        venue_decision: "reject",
      }),
    );
    expect(unwrap(service.collectWeeklyUpdateGaps(sunday)).gaps).toEqual([]);
    expect(unwrap(await service.sendWeeklyUpdateNudges("cron", sunday)).created).toEqual([]);
  });

  it("does not ask for weekly work on a paper explicitly marked presented", async () => {
    const service = labWithPaper();
    unwrap(
      service.upsertPaper({
        id: "paper",
        title: "Causal agents",
        authors: ["Ada Lovelace", "Rahul Shrestha"],
        current_step: "social_posts",
        venue_decision: "accept",
        artifacts: { completed_at: "2026-08-20T12:00:00.000Z" },
      }),
    );
    expect(unwrap(service.collectWeeklyUpdateGaps(sunday)).gaps).toEqual([]);
    expect(unwrap(await service.sendWeeklyUpdateNudges("cron", sunday)).created).toEqual([]);
  });

  it("never asks the head professor for a weekly line, on any paper", async () => {
    const service = labWithPaper();
    unwrap(
      service.upsertLabMember({
        receives_nudges: true,
        id: "zhijing",
        name: "Zhijing Jin",
        slack_user_id: "U3",
      }),
    );
    unwrap(service.updateSettings({ head_professor_member_id: "zhijing" } as never));
    // On the paper as a supervising coauthor, which is where she sits on nearly all of them.
    unwrap(
      service.upsertPaper({
        id: "paper",
        title: "Causal agents",
        authors: ["Ada Lovelace", "Rahul Shrestha", "Zhijing Jin"],
        current_step: "brainstorming_docs",
      }),
    );
    // Out of the preview an admin reads, not merely out of the send: being listed as owing a line
    // on every paper in the lab is the visible half of the problem.
    const gaps = unwrap(service.collectWeeklyUpdateGaps(sunday));
    expect(gaps.gaps.map((gap) => gap.member_id).sort()).toEqual(["ada", "rahul"]);

    const sent = unwrap(await service.sendWeeklyUpdateNudges("cron", sunday));
    expect(sent.asked.sort()).toEqual(["ada", "rahul"]);
    // And no skip line for her either: she is not a delivery that failed, she was never owed one.
    expect(sent.skipped).toEqual([]);
  });

  it("still asks everyone else when no head professor is configured", async () => {
    const service = labWithPaper();
    unwrap(service.updateSettings({ head_professor_member_id: "" } as never));
    const gaps = unwrap(service.collectWeeklyUpdateGaps(sunday));
    expect(gaps.gaps.map((gap) => gap.member_id).sort()).toEqual(["ada", "rahul"]);
  });

  it("keeps the prose out of the audit line", () => {
    const service = labWithPaper();
    unwrap(
      service.savePaperWeeklyUpdate({
        paperId: "paper",
        memberId: "ada",
        body: "Blocked because Rahul never replied",
        nowIso: sunday,
      }),
    );
    const event = service
      .listAuditEvents()
      .find((entry) => entry.type === "paper_weekly_update.saved");
    expect(event?.details).toMatchObject({ paper_id: "paper", week_start: "2026-08-17" });
    expect(JSON.stringify(event?.details)).not.toContain("Blocked");
  });
});

describe("AdminBotService feedback", () => {
  it("stores one standing verdict per member per surface, not one per click", () => {
    const service = new AdminBotService();
    const first = unwrap(
      service.recordFeedback({ featureId: "my-work", rating: 2, memberId: "ada" }),
    );
    const second = unwrap(
      service.recordFeedback({
        featureId: "my-work",
        rating: 4,
        comment: "  better since the timeline  ",
        memberId: "ada",
      }),
    );
    const { entries } = unwrap(service.listFeedback());
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ rating: 4, comment: "better since the timeline" });
    // "When did this person first tell us" is the question a changed rating must not reset.
    expect(second.entry.submitted_at).toBe(first.entry.submitted_at);
  });

  it("keeps two members' verdicts apart and summarizes the surface", () => {
    const service = new AdminBotService();
    unwrap(service.recordFeedback({ featureId: "my-work", rating: 5, memberId: "ada" }));
    unwrap(service.recordFeedback({ featureId: "my-work", rating: 2, memberId: "rahul" }));
    unwrap(service.recordFeedback({ featureId: "profile", rating: 1, memberId: "ada" }));
    const { summaries } = unwrap(service.listFeedback());
    // Worst first: the list exists to find what is not working.
    expect(summaries.map((row) => row.feature_id)).toEqual(["profile", "my-work"]);
    expect(summaries[1]).toMatchObject({ feature_id: "my-work", count: 2, average: 3.5 });
  });

  it("refuses a rating off the scale rather than clamping it", () => {
    const service = new AdminBotService();
    expect(service.recordFeedback({ featureId: "my-work", rating: 0 })).toMatchObject({
      ok: false,
      status: 400,
    });
    expect(service.recordFeedback({ featureId: "my-work", rating: 7 })).toMatchObject({
      ok: false,
      status: 400,
    });
    expect(service.recordFeedback({ featureId: "", rating: 3 })).toMatchObject({
      ok: false,
      status: 400,
    });
    expect(unwrap(service.listFeedback()).entries).toEqual([]);
  });

  it("keeps the comment out of the audit line", () => {
    const service = new AdminBotService();
    unwrap(
      service.recordFeedback({
        featureId: "my-work",
        rating: 3,
        comment: "Zhijing never answers my emails",
        memberId: "ada",
      }),
    );
    const event = service.listAuditEvents().find((entry) => entry.type === "feedback.recorded");
    expect(event?.details).toMatchObject({ feature_id: "my-work", rating: 3, has_comment: true });
    expect(JSON.stringify(event?.details)).not.toContain("Zhijing");
  });
});

describe("AdminBotService member merge", () => {
  // The lab's real collision: the Quick-Start survey and the Slack member export write different
  // halves of one person under two ids.
  function twoHalves() {
    const service = new AdminBotService();
    unwrap(
      service.upsertLabMember({
        receives_nudges: true,
        id: "terry-jingchen-zhang",
        name: "Terry Jingchen Zhang",
        email: "tzkpgc@gmail.com",
        role: "Master's Student",
        affiliation: "ETH",
        research_topics: ["causality"],
        notes: "Source: Quick-Start Survey\nCareer stage: MSc",
      }),
    );
    unwrap(
      service.upsertLabMember({
        receives_nudges: true,
        id: "terry-zhang",
        name: "Terry Zhang",
        email: "zjingchen@cs.toronto.edu",
        slack_user_id: "U09QKBM74M6",
        location: "Asia/Chongqing",
        research_topics: ["multi-agent"],
        notes: "Created from the Slack member export.",
      }),
    );
    return service;
  }

  it("pairs the two halves up without pairing distinct people", () => {
    const service = twoHalves();
    unwrap(
      service.upsertLabMember({ receives_nudges: true, id: "someone-else", name: "Ada Lovelace" }),
    );
    const { pairs } = unwrap(service.listDuplicateMembers());
    expect(pairs).toHaveLength(1);
    expect([pairs[0]?.left.id, pairs[0]?.right.id].toSorted()).toEqual([
      "terry-jingchen-zhang",
      "terry-zhang",
    ]);
  });

  it("folds the duplicate into the survivor and retires it", () => {
    const service = twoHalves();
    const merged = unwrap(
      service.mergeLabMembers({
        survivorId: "terry-jingchen-zhang",
        duplicateId: "terry-zhang",
        actorId: "andrew-kim",
      }),
    );
    // Everything only the Slack half knew.
    expect(merged.member).toMatchObject({
      id: "terry-jingchen-zhang",
      name: "Terry Jingchen Zhang",
      slack_user_id: "U09QKBM74M6",
      location: "Asia/Chongqing",
    });
    expect(merged.member.research_topics).toEqual(["causality", "multi-agent"]);
    expect(merged.member.notes).toContain("Career stage: MSc");
    expect(merged.member.notes).toContain("Created from the Slack member export.");
    // The login identity is never carried across, so it shows up as a conflict instead.
    expect(merged.member.email).toBe("tzkpgc@gmail.com");
    // And the retired row is gone from the roster.
    const { members } = unwrap(service.listLabMembers());
    expect(members.map((member) => member.id)).toEqual(["terry-jingchen-zhang"]);
    expect(unwrap(service.listDuplicateMembers()).pairs).toEqual([]);
  });

  it("moves the rows that named the retired member", () => {
    const service = twoHalves();
    unwrap(
      service.upsertPaper({
        id: "paper",
        title: "A paper",
        authors: ["Terry Jingchen Zhang"],
        current_step: "brainstorming_docs",
      }),
    );
    unwrap(
      service.setConferenceAttendee({
        paperId: "paper",
        name: "Terry Zhang",
        memberId: "terry-zhang",
        attending: "yes",
        actorId: "andrew-kim",
        privileged: true,
      }),
    );
    const merged = unwrap(
      service.mergeLabMembers({
        survivorId: "terry-jingchen-zhang",
        duplicateId: "terry-zhang",
        actorId: "andrew-kim",
      }),
    );
    expect(Object.values(merged.moved).reduce((sum, count) => sum + count, 0)).toBeGreaterThan(0);
    const attendees = unwrap(service.listPaperSlots("paper", { isAdmin: true })).attendees;
    expect(attendees.map((row) => row.member_id)).toEqual(["terry-jingchen-zhang"]);
  });

  it("refuses to merge a record into itself, or a record that does not exist", () => {
    const service = twoHalves();
    expect(
      service.mergeLabMembers({
        survivorId: "terry-zhang",
        duplicateId: "terry-zhang",
        actorId: "andrew-kim",
      }),
    ).toMatchObject({ ok: false, status: 400 });
    expect(
      service.mergeLabMembers({
        survivorId: "terry-zhang",
        duplicateId: "nobody",
        actorId: "andrew-kim",
      }),
    ).toMatchObject({ ok: false, status: 404 });
  });

  it("records the whole retired record in the audit, because a merge has no undo", () => {
    const service = twoHalves();
    unwrap(
      service.mergeLabMembers({
        survivorId: "terry-jingchen-zhang",
        duplicateId: "terry-zhang",
        actorId: "andrew-kim",
      }),
    );
    const event = service.listAuditEvents().find((entry) => entry.type === "lab_member.merged");
    expect(event?.actor).toBe("andrew-kim");
    expect(event?.details).toMatchObject({
      survivor_id: "terry-jingchen-zhang",
      duplicate_id: "terry-zhang",
    });
    expect(
      (event?.details as { retired_record?: { slack_user_id?: string } })?.retired_record,
    ).toMatchObject({ slack_user_id: "U09QKBM74M6" });
  });
});

describe("AdminBotService member deletion", () => {
  function roster() {
    const store = new AdminBotMemoryStore();
    const service = new AdminBotService(store);
    unwrap(
      service.upsertLabMember({
        receives_nudges: true,
        id: "andrew-kim",
        name: "Andrew Kim",
        email: "akim@cs.toronto.edu",
      }),
    );
    unwrap(
      service.upsertLabMember({
        receives_nudges: true,
        id: "zhijing-jin",
        name: "Zhijing Jin",
        email: "zhijing@cs.toronto.edu",
      }),
    );
    // The import artefacts: a name and nothing to reach them by.
    unwrap(service.upsertLabMember({ id: "ghost-row", name: "Ghost Row" }));
    // Reachable at one address each, and so not address-less.
    unwrap(
      service.upsertLabMember({
        id: "calendar-only",
        name: "Calendar Only",
        calendar_email: "calendar-only@gmail.com",
      }),
    );
    unwrap(
      service.upsertLabMember({
        id: "correspondence-only",
        name: "Correspondence Only",
        correspondence_email: "corr@company.example",
      }),
    );
    unwrap(service.updateSettings({ head_professor_member_id: "zhijing-jin" }));
    return { service, store };
  }

  const ids = (service: AdminBotService) =>
    unwrap(service.listLabMembers()).members.map((member) => member.id);

  it("deletes a member and the rows that named them", () => {
    const { service, store } = roster();
    store.saveMemberNotification({
      id: "notif_ghost",
      member_id: "ghost-row",
      kind: "profile",
      title: "Your profile is missing required fields",
      body: "...",
      created_at: "2026-08-27T09:20:00.000Z",
    });
    expect(store.listMemberNotifications("ghost-row")).toHaveLength(1);

    const result = unwrap(
      service.deleteLabMember({ memberId: "ghost-row", actorId: "andrew-kim" }),
    );
    expect(result.deleted_id).toBe("ghost-row");
    expect(result.removed).toMatchObject({ member_notifications: 1 });
    expect(ids(service)).not.toContain("ghost-row");
    expect(store.listMemberNotifications("ghost-row")).toHaveLength(0);
  });

  it("refuses to delete the actor, the head professor, or somebody who does not exist", () => {
    const { service } = roster();
    expect(
      service.deleteLabMember({ memberId: "andrew-kim", actorId: "andrew-kim" }),
    ).toMatchObject({ ok: false, status: 400 });
    expect(
      service.deleteLabMember({ memberId: "zhijing-jin", actorId: "andrew-kim" }),
    ).toMatchObject({ ok: false, status: 409 });
    expect(service.deleteLabMember({ memberId: "nobody", actorId: "andrew-kim" })).toMatchObject({
      ok: false,
      status: 404,
    });
  });

  it("records the whole deleted record in the audit, because a delete has no undo", () => {
    const { service } = roster();
    unwrap(service.deleteLabMember({ memberId: "ghost-row", actorId: "andrew-kim" }));
    const event = service.listAuditEvents().find((entry) => entry.type === "lab_member.deleted");
    expect(event?.actor).toBe("andrew-kim");
    expect(
      (event?.details as { deleted_record?: { name?: string } })?.deleted_record,
    ).toMatchObject({ name: "Ghost Row" });
  });

  it("counts any of the three addresses as reachable, so only the truly address-less are listed", () => {
    const { service } = roster();
    const { deletable } = unwrap(service.listMembersWithoutEmail("andrew-kim"));
    expect(deletable.map((row) => row.id)).toEqual(["ghost-row"]);
  });

  it("previews by default and deletes nobody until asked", () => {
    const { service } = roster();
    const preview = unwrap(service.deleteMembersWithoutEmail({ actorId: "andrew-kim" }));
    expect(preview.dry_run).toBe(true);
    expect(preview.deleted.map((row) => row.id)).toEqual(["ghost-row"]);
    expect(ids(service)).toContain("ghost-row");

    const done = unwrap(
      service.deleteMembersWithoutEmail({ actorId: "andrew-kim", dryRun: false }),
    );
    expect(done.dry_run).toBe(false);
    expect(done.deleted.map((row) => row.id)).toEqual(["ghost-row"]);
    expect(ids(service)).not.toContain("ghost-row");
    // The reachable rows are untouched, whichever of the three addresses reaches them.
    expect(ids(service)).toEqual(expect.arrayContaining(["calendar-only", "correspondence-only"]));
  });

  it("never bulk-deletes an account somebody can still sign in to", () => {
    const { service, store } = roster();
    // The shared `admin` login: no address on the roster row, but a working credential.
    store.saveCredential({
      member_id: "ghost-row",
      email: "admin",
      password_scrypt: "scrypt$16384$8$1$salt$hash",
      claimed_at: "2026-08-21T07:35:21.366Z",
      updated_at: "2026-08-21T07:35:21.366Z",
    });
    const preview = unwrap(service.listMembersWithoutEmail("andrew-kim"));
    expect(preview.deletable.map((row) => row.id)).not.toContain("ghost-row");
    expect(preview.blocked.map((row) => row.id)).toContain("ghost-row");

    const done = unwrap(
      service.deleteMembersWithoutEmail({ actorId: "andrew-kim", dryRun: false }),
    );
    expect(done.deleted).toHaveLength(0);
    expect(ids(service)).toContain("ghost-row");

    // A named delete still refuses, and only `force` takes it.
    expect(service.deleteLabMember({ memberId: "ghost-row", actorId: "andrew-kim" })).toMatchObject(
      { ok: false, status: 409 },
    );
    unwrap(service.deleteLabMember({ memberId: "ghost-row", actorId: "andrew-kim", force: true }));
    expect(ids(service)).not.toContain("ghost-row");
  });
});

describe("AdminBotService", () => {
  it("keeps a gated action pending until an allowed role approves the payload hash", () => {
    const service = new AdminBotService();
    const proposal = unwrap(
      service.createProposal({
        type: "email.send",
        summary: "Email Jane Doe the trial offer",
        target: { name: "Jane Doe" },
      }),
    );

    expect(proposal.status).toBe("pending");
    expect(proposal.risk_tier).toBe("T3");
    expect(proposal.approval_requirement).toEqual({
      requires_approval: true,
      approver_roles: ["admin"],
      min_approvals: 1,
    });

    expect(
      service.approve(proposal.id, {
        payload_hash: proposal.payload_hash,
        approver_role: "guest",
      }),
    ).toEqual({ ok: false, status: 403, error: { message: "approver role not allowed: guest" } });

    const approved = unwrap(
      service.approve(proposal.id, {
        payload_hash: proposal.payload_hash,
        approver_role: "admin",
        approver_id: "andrew",
      }),
    );

    expect(approved.status).toBe("approved");
    expect(approved.approvals).toHaveLength(1);
  });

  it("requires two approvals for public posts before execution", async () => {
    const service = new AdminBotService();
    const proposal = unwrap(
      service.createProposal({
        type: "social_media.post_publicly",
        summary: "Post paper announcement",
      }),
    );

    expect(
      service.approve(proposal.id, {
        payload_hash: proposal.payload_hash,
        approver_role: "admin",
        approver_id: "pi-1",
      }),
    ).toMatchObject({ ok: true });
    expect(service.getProposal(proposal.id)?.status).toBe("pending");
    expect(await service.execute(proposal.id, { dry_run: true })).toEqual({
      ok: false,
      status: 409,
      error: { message: "proposal is not approved" },
    });

    unwrap(
      service.approve(proposal.id, {
        payload_hash: proposal.payload_hash,
        approver_role: "admin",
        approver_id: "manager-1",
      }),
    );

    const result = unwrap(
      await service.execute(proposal.id, {
        dry_run: true,
        idempotency_key: "post-paper-announcement",
      }),
    );
    expect(result).toMatchObject({
      action_id: proposal.id,
      status: "simulated",
      dry_run: true,
      idempotency_key: "post-paper-announcement",
    });
    expect(service.getProposal(proposal.id)?.status).toBe("approved");
  });

  it("requires approval for Slack message proposals", () => {
    const service = new AdminBotService();
    const proposal = unwrap(
      service.createProposal({
        type: "slack.send_message",
        summary: "Send Slack DM to U09NYHPDDL4",
        target: { service: "slack", target: "U09NYHPDDL4" },
        proposed_payload: {
          tool: "message",
          action: "send",
          channel: "slack",
          target: "U09NYHPDDL4",
          message: "Welcome to the workspace.",
        },
      }),
    );

    expect(proposal.status).toBe("pending");
    expect(proposal.risk_tier).toBe("T3");
    expect(proposal.approval_requirement).toEqual({
      requires_approval: true,
      approver_roles: ["admin"],
      min_approvals: 1,
    });

    expect(
      service.approve(proposal.id, {
        payload_hash: proposal.payload_hash,
        approver_role: "admin",
      }),
    ).toMatchObject({ ok: true });
  });

  it("auto-approves observational join form classification", async () => {
    const service = new AdminBotService();
    const proposal = unwrap(
      service.createProposal({
        type: "join_form.classify",
        summary: "Classify response 1",
      }),
    );

    expect(proposal.status).toBe("approved");
    expect(proposal.risk_tier).toBe("T0");
    expect(proposal.approval_requirement.requires_approval).toBe(false);
    expect(unwrap(await service.execute(proposal.id, { dry_run: true })).status).toBe("simulated");
  });

  it("rejects changed payload hashes and replays idempotent execution", async () => {
    const execute = vi.fn(async () => ({ handled: true }));
    const service = new AdminBotService(undefined, { executor: { execute } });
    const proposal = unwrap(
      service.createProposal({
        type: "email.send",
        summary: "Send candidate email",
      }),
    );

    expect(
      service.approve(proposal.id, {
        payload_hash: "wrong-hash",
        approver_role: "admin",
      }),
    ).toEqual({ ok: false, status: 409, error: { message: "payload hash mismatch" } });

    unwrap(
      service.approve(proposal.id, {
        payload_hash: proposal.payload_hash,
        approver_role: "admin",
      }),
    );
    const first = unwrap(
      await service.execute(proposal.id, {
        dry_run: false,
        idempotency_key: "email-send-1",
      }),
    );
    const second = unwrap(
      await service.execute(proposal.id, {
        dry_run: false,
        idempotency_key: "email-send-1",
      }),
    );

    expect(second).toEqual(first);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(service.listAuditEvents().map((event) => event.type)).toContain(
      "execution.idempotent_replay",
    );
  });

  it("serializes concurrent executions across action ids by idempotency key", async () => {
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const execute = vi.fn(async () => {
      await blocked;
      return { handled: true };
    });
    const service = new AdminBotService(undefined, { executor: { execute } });
    const proposals = ["first", "second"].map((summary) =>
      unwrap(service.createProposal({ type: "email.send", summary })),
    );
    for (const proposal of proposals) {
      unwrap(
        service.approve(proposal.id, {
          payload_hash: proposal.payload_hash,
          approver_role: "admin",
        }),
      );
    }

    const first = service.execute(proposals[0]!.id, {
      dry_run: false,
      idempotency_key: "one-external-email",
    });
    const second = service.execute(proposals[1]!.id, {
      dry_run: false,
      idempotency_key: "one-external-email",
    });
    release();

    const [firstResult, secondResult] = await Promise.all([first, second]);
    expect(firstResult).toEqual(secondResult);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("removes a pending proposal while retaining rejected audit state", () => {
    const service = new AdminBotService();
    const proposal = unwrap(
      service.createProposal({
        type: "slack.send_message",
        summary: "Send a test DM",
        proposed_payload: { message: "hello" },
      }),
    );

    const removed = unwrap(
      service.removePending(proposal.id, { actor: "control-ui", note: "no longer needed" }),
    );

    expect(removed.status).toBe("rejected");
    expect(unwrap(service.listPending()).proposals).toEqual([]);
    expect(
      service.approve(proposal.id, {
        payload_hash: proposal.payload_hash,
        approver_role: "admin",
      }),
    ).toEqual({ ok: false, status: 409, error: { message: "proposal is removed" } });
    expect(service.listAuditEvents()).toContainEqual(
      expect.objectContaining({
        action_id: proposal.id,
        type: "proposal.removed",
        actor: "control-ui",
        details: expect.objectContaining({ note: "no longer needed" }),
      }),
    );
  });

  it("removes an approved but unexecuted proposal", () => {
    const service = new AdminBotService();
    const proposal = unwrap(
      service.createProposal({
        type: "join_form.classify",
        summary: "Classify test response",
        proposed_payload: { responseId: "response-1" },
      }),
    );

    expect(proposal.status).toBe("approved");
    const removed = unwrap(service.removePending(proposal.id, { actor: "control-ui" }));
    expect(removed.status).toBe("rejected");
    expect(unwrap(service.listPending()).proposals).toEqual([]);
  });

  // A connector that recognizes an action and declines to deliver it (a delivery kill switch) must
  // not leave the system claiming it happened -- the audit trail is the product's whole promise.
  describe("a connector that withholds delivery", () => {
    const withholding = {
      execute: vi.fn(async () => ({
        handled: true,
        delivered: false,
        reason: "ADMINBOT_OPENREVIEW_SEND is not set to 1",
      })),
    };

    function approvedProposal(service: AdminBotService) {
      return unwrap(
        service.createProposal({
          type: "slack.send_message",
          summary: "Tell the group",
          proposed_payload: { channel: "slack", target: "C1", message: "hello" },
        }),
      );
    }

    it("records it as simulated, not executed, and says why", async () => {
      const service = new AdminBotService(undefined, { executor: withholding });
      const proposal = approvedProposal(service);
      unwrap(
        service.approve(proposal.id, {
          payload_hash: proposal.payload_hash,
          approver_role: "admin",
          approver_id: "zhijing",
        }),
      );

      const executed = unwrap(await service.execute(proposal.id, { dry_run: false }));
      expect(executed.status).toBe("simulated");
      // The caller hears why too, so a click that sent nothing is not reported as a send.
      expect(executed.not_delivered_reason).toBe("ADMINBOT_OPENREVIEW_SEND is not set to 1");

      // The proposal is still approved and waiting, never executed.
      expect(
        unwrap(service.listPending()).proposals.find((p) => p.id === proposal.id)?.status,
      ).not.toBe("executed");

      const audit = service.listAuditEvents();
      expect(audit.some((event) => event.type === "execution.executed")).toBe(false);
      const simulated = audit.find((event) => event.type === "execution.simulated");
      expect(simulated).toBeDefined();
      expect(JSON.stringify(simulated?.details)).toContain("ADMINBOT_OPENREVIEW_SEND");
    });

    // No execution result is stored for a withheld send, so flipping the switch and executing
    // again really delivers instead of replaying the cached "simulated" answer.
    it("still delivers when the same proposal is executed after the switch is on", async () => {
      const executor = {
        execute: vi.fn(async () => ({ handled: true, delivered: false, reason: "off" })),
      };
      const service = new AdminBotService(undefined, { executor });
      const proposal = approvedProposal(service);
      unwrap(
        service.approve(proposal.id, {
          payload_hash: proposal.payload_hash,
          approver_role: "admin",
          approver_id: "zhijing",
        }),
      );

      expect(unwrap(await service.execute(proposal.id, { dry_run: false })).status).toBe(
        "simulated",
      );

      executor.execute.mockImplementation(async () => ({ handled: true }));
      expect(unwrap(await service.execute(proposal.id, { dry_run: false })).status).toBe(
        "executed",
      );
    });
  });

  describe("Slack channel naming enforcement", () => {
    it("reminds owner on invalid names, then proposes a rename after 48 hours", async () => {
      const executor = { execute: vi.fn(async () => ({ handled: true })) };
      const service = new AdminBotService(undefined, { executor });

      const created = await service.processSlackChannelNamingEvent({
        event_type: "channel_created",
        channel_id: "C1",
        channel_name: "eu-post-training",
        owner_user_id: "U1",
      });
      expect(created).toMatchObject({
        ok: true,
        payload: { status: "reminder_sent", suggested_name: "proj-eu-post-training" },
      });

      const now = Date.now();
      const beforeDue = await service.runSlackChannelNamingSweep(
        "cron",
        new Date(now + 47 * 60 * 60 * 1000).toISOString(),
      );
      expect(beforeDue).toMatchObject({
        ok: true,
        payload: { reminders_pending: 1, renames_proposed: 0 },
      });

      const due = await service.runSlackChannelNamingSweep(
        "cron",
        new Date(now + 49 * 60 * 60 * 1000).toISOString(),
      );
      expect(due).toMatchObject({
        ok: true,
        payload: { renames_proposed: 1, skipped: 0 },
      });

      // The reminder DM, and nothing else: renaming somebody's channel is a T3 action an admin
      // approves, so the sweep leaves it on the Actions tab rather than executing it.
      expect(executor.execute).toHaveBeenCalledTimes(1);
      const pending = unwrap(service.listPending()).proposals;
      const rename = pending.find((proposal) => proposal.type === "slack.rename_channel");
      // "pending" is what puts it on the Actions tab waiting for an admin. It used to be a T1
      // auto policy, which is what let the old sweep approve its own rename.
      expect(rename).toMatchObject({
        status: "pending",
        risk_tier: "T3",
        proposed_payload: { channel_id: "C1", new_name: "proj-eu-post-training" },
      });
      expect(rename?.approval_requirement).toMatchObject({
        requires_approval: true,
        approver_roles: ["admin"],
      });
      // The owner is named in the rationale, so whoever approves knows who was already asked.
      expect(rename?.rationale).toContain("U1");
    });

    // The sweep is a button somebody can press twice in a morning, and a second press must not
    // file a second rename for a channel already waiting on an answer.
    it("reports a rename already awaiting approval instead of filing another", async () => {
      const executor = { execute: vi.fn(async () => ({ handled: true })) };
      const service = new AdminBotService(undefined, { executor });
      await service.processSlackChannelNamingEvent({
        event_type: "channel_created",
        channel_id: "C3",
        channel_name: "eu-post-training",
        owner_user_id: "U3",
      });
      const due = new Date(Date.now() + 49 * 60 * 60 * 1000).toISOString();

      expect(await service.runSlackChannelNamingSweep("admin", due)).toMatchObject({
        payload: { renames_proposed: 1 },
      });
      expect(await service.runSlackChannelNamingSweep("admin", due)).toMatchObject({
        payload: { renames_proposed: 0, renames_awaiting_approval: 1 },
      });

      const renames = unwrap(service.listPending()).proposals.filter(
        (proposal) => proposal.type === "slack.rename_channel",
      );
      expect(renames).toHaveLength(1);
    });

    it("clears pending enforcement when the channel is renamed to a compliant name", async () => {
      const executor = { execute: vi.fn(async () => ({ handled: true })) };
      const service = new AdminBotService(undefined, { executor });

      await service.processSlackChannelNamingEvent({
        event_type: "channel_created",
        channel_id: "C2",
        channel_name: "rule-coherence-project",
        owner_user_id: "U2",
      });
      const renamed = await service.processSlackChannelNamingEvent({
        event_type: "channel_rename",
        channel_id: "C2",
        channel_name: "proj-rule-coherence-project",
      });
      expect(renamed).toMatchObject({ ok: true, payload: { status: "compliant" } });

      const sweep = await service.runSlackChannelNamingSweep("cron", "2099-01-01T00:00:00.000Z");
      expect(sweep).toMatchObject({ ok: true, payload: { scanned: 0, renames_proposed: 0 } });
    });
  });

  it("hashes equivalent object payloads consistently", () => {
    expect(payloadHash({ b: 2, a: { y: true, x: "x" } })).toBe(
      payloadHash({ a: { x: "x", y: true }, b: 2 }),
    );
  });

  it("stores lab member privilege levels with computed access grants", () => {
    const service = new AdminBotService();
    const member = unwrap(
      service.upsertLabMember({
        receives_nudges: true,
        id: "zhijing",
        name: "Zhijing",
        email: "zhijing@cs.toronto.edu",
        privilege_level: "admin",
        role: "Professor",
        status: "active",
        research_branch: "Machine intelligence",
        research_topics: ["reasoning", "alignment"],
        projects: ["AdminBot", "Jinesis"],
        hours_per_week: 40,
        availability: [
          { start: "2026-08-01", end: "2026-09-03", project: "AdminBot", hours_per_week: 28 },
          { start: "2026-08-01", end: "2026-09-03", project: "Jinesis", hours_per_week: 12 },
        ],
        affiliation: "Jinesis",
        location: "Cambridge, MA",
        timezone: "America/New_York",
      }),
    );

    expect(member).toMatchObject({
      research_branch: "Machine intelligence",
      projects: ["AdminBot", "Jinesis"],
      availability: [
        { start: "2026-08-01", end: "2026-09-03", project: "AdminBot", hours_per_week: 28 },
        { start: "2026-08-01", end: "2026-09-03", project: "Jinesis", hours_per_week: 12 },
      ],
    });
    expect(member.access).toContainEqual({
      service: "slack",
      access: "admin",
      scope: "lab workspace",
    });
    expect(unwrap(service.listLabMembers()).members).toEqual([member]);
    expect(service.listAuditEvents().map((event) => event.type)).toContain("lab_member.upserted");
  });

  it("validates lab member workload and status fields", () => {
    const service = new AdminBotService();

    expect(
      service.upsertLabMember({
        receives_nudges: true,
        id: "invalid-availability",
        name: "Invalid Availability",
        availability: [
          { start: "2026-09-03", end: "2026-08-01", project: "A", hours_per_week: 10 },
        ],
      }),
    ).toMatchObject({ ok: false, status: 400 });
    // Role is a closed vocabulary: the roster is filtered and counted by it, and three spellings
    // of "PhD student" made those counts lie.
    expect(
      service.upsertLabMember({
        receives_nudges: true,
        id: "invalid-role",
        name: "Invalid Role",
        role: "Chief Scientist",
      }),
    ).toMatchObject({ ok: false, status: 400 });
    expect(
      service.upsertLabMember({
        receives_nudges: true,
        id: "vocab-role",
        name: "Vocab Role",
        role: "Predoctoral gap-year researcher",
      }).ok,
    ).toBe(true);
    // Several roles at once: people here are routinely two things, and every part is checked
    // against the same vocabulary so the counts stay honest.
    expect(
      service.upsertLabMember({
        receives_nudges: true,
        id: "multi-role",
        name: "Multi Role",
        role: "PhD Student, Lab Manager",
      }).ok,
    ).toBe(true);
    // One good half does not carry a bad one.
    expect(
      service.upsertLabMember({
        receives_nudges: true,
        id: "half-invalid-role",
        name: "Half Invalid Role",
        role: "PhD Student, Chief Scientist",
      }),
    ).toMatchObject({ ok: false, status: 400 });
    // A role nobody has recorded yet is different from a wrong one.
    expect(
      service.upsertLabMember({ receives_nudges: true, id: "no-role", name: "No Role", role: "" })
        .ok,
    ).toBe(true);
    expect(
      service.upsertLabMember({
        receives_nudges: true,
        id: "invalid-hours",
        name: "Invalid Hours",
        hours_per_week: 169,
      }),
    ).toMatchObject({ ok: false, status: 400 });
    expect(
      service.upsertLabMember({
        receives_nudges: true,
        id: "invalid-status",
        name: "Invalid Status",
        status: "away" as never,
      }),
    ).toMatchObject({ ok: false, status: 400 });
  });

  it("accepts a collaborator subgroup only for external collaborators", () => {
    const service = new AdminBotService();
    const collaborator = unwrap(
      service.upsertLabMember({
        receives_nudges: true,
        id: "sub",
        name: "Sub",
        privilege_level: "external_collaborator",
        collaborator_subgroup: "coauthor_minor",
      }),
    );
    expect(collaborator.collaborator_subgroup).toBe("coauthor_minor");

    // The stored level is enough: an edit that does not resend privilege_level still validates.
    expect(
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "sub",
          name: "Sub",
          collaborator_subgroup: "alumni",
        }),
      ).collaborator_subgroup,
    ).toBe("alumni");

    // A promotion drops the subgroup rather than leaving a stale one on the record.
    expect(
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "sub",
          name: "Sub",
          privilege_level: "member",
        }),
      ).collaborator_subgroup,
    ).toBeUndefined();

    for (const rejected of [
      // "sub" is a plain member after the promotion above, so its stored level refuses this now.
      { id: "sub", name: "Sub", collaborator_subgroup: "alumni" },
      {
        id: "bad-level-2",
        name: "Bad Level",
        privilege_level: "admin",
        collaborator_subgroup: "alumni",
      },
      {
        id: "bad-value",
        name: "Bad Value",
        privilege_level: "external_collaborator",
        collaborator_subgroup: "pen_pal",
      },
    ] as const) {
      expect(service.upsertLabMember(rejected as never)).toMatchObject({ ok: false, status: 400 });
    }
  });

  it("lets a member self-edit whitelisted fields but not the governance fields", () => {
    const service = new AdminBotService();
    unwrap(
      service.upsertLabMember({
        receives_nudges: true,
        id: "self-edit",
        name: "Self Edit",
        email: "self-edit@cs.toronto.edu",
        privilege_level: "member",
      }),
    );

    const updated = unwrap(service.updateOwnProfile("self-edit", { role: "Industry Researcher" }));
    expect(updated.role).toBe("Industry Researcher");

    // Annotation languages are the member's own answer, over a closed list.
    expect(
      unwrap(service.updateOwnProfile("self-edit", { annotation_languages: "English, Hindi" }))
        .annotation_languages,
    ).toBe("English, Hindi");
    expect(
      service.updateOwnProfile("self-edit", { annotation_languages: "English, Elvish" }),
    ).toMatchObject({ ok: false });
    expect(
      unwrap(service.updateOwnProfile("self-edit", { annotation_languages: "" }))
        .annotation_languages,
    ).toBe("");
    expect(updated.privilege_level).toBe("member");

    for (const governed of [
      { privilege_level: "admin" },
      { collaborator_subgroup: "coauthor_major" },
      { status: "alumni" },
      { email: "elsewhere@example.test" },
      { access_overrides: [{ service: "slack", access: "admin" }] },
    ]) {
      expect(service.updateOwnProfile("self-edit", governed)).toMatchObject({
        ok: false,
        status: 400,
      });
    }
  });

  // The lab runs no object storage, so an uploaded picture lives on the record as a data URL. It
  // used to fail the https check that guards the link fields, which made the upload control inert.
  it("stores an uploaded profile photo inline, within the size and type limits", () => {
    const service = new AdminBotService();
    unwrap(
      service.upsertLabMember({
        receives_nudges: true,
        id: "photo",
        name: "Photo Member",
        email: "photo@cs.toronto.edu",
        privilege_level: "member",
      }),
    );

    const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==";
    expect(unwrap(service.updateOwnProfile("photo", { avatar_url: png })).avatar_url).toBe(png);

    // An SVG is a document that can carry script, and this value is rendered as an <img src>.
    expect(
      service.updateOwnProfile("photo", {
        avatar_url: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
      }),
    ).toMatchObject({ ok: false, status: 400 });

    // Over the 512 KB cap the upload control already enforces client-side.
    const oversized = `data:image/png;base64,${"A".repeat(1024 * 1024)}`;
    expect(service.updateOwnProfile("photo", { avatar_url: oversized })).toMatchObject({
      ok: false,
      status: 400,
    });

    // A link out is still a link: the other fields keep refusing data URLs.
    expect(service.updateOwnProfile("photo", { cv_url: png })).toMatchObject({
      ok: false,
      status: 400,
    });

    // And a real https photo URL still works.
    const hosted = "https://example.test/avatar.png";
    expect(unwrap(service.updateOwnProfile("photo", { avatar_url: hosted })).avatar_url).toBe(
      hosted,
    );
  });

  // The URN is looked up by the lab, not typed by the member, so a self update carrying one is
  // dropped like any other non-whitelisted key -- the disabled control on the profile page is the
  // label for this rule, never the rule itself.
  // It used to be dropped from a self update, which made the profile page's disabled control a
  // rule rather than a hint. Both are gone: the field's own help text tells the member to look
  // their URN up in the collector tool and paste it here, and now they can.
  it("takes a linkedin_urn a member pasted in, and still lets an admin set it", () => {
    const service = new AdminBotService();
    unwrap(
      service.upsertLabMember({
        receives_nudges: true,
        id: "urn-member",
        name: "URN Member",
        email: "urn-member@cs.toronto.edu",
        privilege_level: "member",
      }),
    );

    const selfEdited = unwrap(
      service.updateOwnProfile("urn-member", {
        linkedin_urn: "ACoAAB7654321",
        role: "Postdoc",
      }),
    );
    expect(selfEdited.linkedin_urn).toBe("ACoAAB7654321");
    expect(selfEdited.role).toBe("Postdoc");

    const byAdmin = unwrap(
      service.upsertLabMember({
        receives_nudges: true,
        id: "urn-member",
        name: "URN Member",
        email: "urn-member@cs.toronto.edu",
        privilege_level: "member",
        linkedin_urn: "ACoAAB1234567",
      }),
    );
    expect(byAdmin.linkedin_urn).toBe("ACoAAB1234567");
  });

  describe("topic channels", () => {
    const CHANNELS = [
      "discussion-causal-inference",
      "discussion-mechanism-design",
      "meeting-causal-inference",
    ];

    function labWith(members: Array<Record<string, unknown>>) {
      const store = new AdminBotMemoryStore();
      const service = new AdminBotService(store, {
        executor: { execute: async () => ({ handled: true }) },
      });
      for (const member of members) {
        unwrap(
          service.upsertLabMember({
            receives_nudges: true,
            privilege_level: "external_collaborator",
            slack_user_id: `U-${member.id}`,
            ...member,
          } as never),
        );
      }
      return { service, store };
    }

    // The matrix gives discussion channels to four subgroups and the weekly meeting to
    // coauthor-major alone, so the same person matches different families by subgroup.
    it("offers discussion channels widely and the meeting channel only to coauthor-major", () => {
      const { service } = labWith([
        {
          id: "major",
          name: "Major",
          collaborator_subgroup: "coauthor_major",
          research_topics: ["causal inference"],
        },
        {
          id: "minor",
          name: "Minor",
          collaborator_subgroup: "coauthor_minor",
          research_topics: ["causal inference"],
        },
      ]);
      const roster = service.topicChannelRoster(CHANNELS);
      expect(roster.find((r) => r.member_id === "major")?.channels).toEqual([
        "discussion-causal-inference",
        "meeting-causal-inference",
      ]);
      // No meeting channel: the matrix does not give coauthor-minor the weekly meeting.
      expect(roster.find((r) => r.member_id === "minor")?.channels).toEqual([
        "discussion-causal-inference",
      ]);
    });

    it("leaves out subgroups the matrix does not name, and alumni", () => {
      const { service } = labWith([
        {
          id: "prof",
          name: "Prof",
          collaborator_subgroup: "external_prof",
          research_topics: ["causal inference"],
        },
        {
          id: "gone",
          name: "Gone",
          collaborator_subgroup: "coauthor_major",
          member_type: "alumni",
          research_topics: ["causal inference"],
        },
      ]);
      expect(service.topicChannelRoster(CHANNELS)).toEqual([]);
    });

    it("invites into each matched channel", async () => {
      const { service, store } = labWith([
        {
          id: "major",
          name: "Major",
          collaborator_subgroup: "coauthor_major",
          research_topics: ["causal inference"],
        },
      ]);
      const result = unwrap(await service.syncTopicChannels("cron", CHANNELS));
      expect(result.invited).toEqual([
        { member_id: "major", channel: "discussion-causal-inference" },
        { member_id: "major", channel: "meeting-causal-inference" },
      ]);
      expect(store.listProposalsByType("slack.invite_to_channel")).toHaveLength(2);
    });

    // A caller could pass anything; only our two families are acted on.
    it("ignores channels outside the topic families", async () => {
      const { service } = labWith([
        {
          id: "major",
          name: "Major",
          collaborator_subgroup: "coauthor_major",
          research_topics: ["causal inference"],
        },
      ]);
      const result = unwrap(
        await service.syncTopicChannels("cron", ["proj-cais", "jinesis-active", "random-active"]),
      );
      expect(result.invited).toEqual([]);
    });
  });

  describe("themed meeting invites", () => {
    const MEETINGS = [{ event_id: "e1", summary: "Theme: Causal Inference" }];

    function labWith(members: Array<Record<string, unknown>>) {
      const store = new AdminBotMemoryStore();
      const service = new AdminBotService(store, {
        executor: { execute: async () => ({ handled: true }) },
      });
      for (const member of members) {
        unwrap(
          service.upsertLabMember({
            receives_nudges: true,
            privilege_level: "external_collaborator",
            ...member,
          } as never),
        );
      }
      return { service, store };
    }

    // The channel is the source of truth for who attends: whoever the lab put in the room. That
    // picks up somebody added by hand, and does not re-invite somebody who left.
    it("invites the calendar address of whoever is in the meeting channel", async () => {
      const { service, store } = labWith([
        {
          id: "ada",
          name: "Ada",
          slack_user_id: "U-ADA",
          email: "ada@cs.toronto.edu",
          calendar_email: "ada.personal@gmail.com",
        },
      ]);
      const result = unwrap(
        await service.syncThemedMeetingInvites("cron", {
          meetings: MEETINGS,
          channels: [{ channel: "meeting-causal-inference", slack_user_ids: ["U-ADA"] }],
          calendarId: "cal-1",
        }),
      );
      // The calendar address, not the institutional one: a Google invite has to reach the account
      // the person keeps their calendar in.
      expect(result.invited).toEqual([
        {
          event_id: "e1",
          channel: "meeting-causal-inference",
          attendees: ["ada.personal@gmail.com"],
        },
      ]);
      const proposal = store.listProposalsByType("calendar.add_attendees")[0];
      expect(proposal?.proposed_payload).toMatchObject({
        calendar_id: "cal-1",
        event_id: "e1",
        attendees: ["ada.personal@gmail.com"],
      });
      // T3 in the policy table: an admin approves before anybody lands on a recurring invite.
      expect(proposal?.status).not.toBe("executed");
    });

    it("uses the saved account email when Calendar email is absent", async () => {
      const { service } = labWith([
        { id: "ada", name: "Ada", slack_user_id: "U-ADA", email: "ada@cs.toronto.edu" },
      ]);
      const result = unwrap(
        await service.syncThemedMeetingInvites("cron", {
          meetings: MEETINGS,
          channels: [{ channel: "meeting-causal-inference", slack_user_ids: ["U-ADA"] }],
          calendarId: "cal-1",
        }),
      );
      expect(result.invited).toEqual([
        { event_id: "e1", channel: "meeting-causal-inference", attendees: ["ada@cs.toronto.edu"] },
      ]);
      expect(result.skipped).toEqual([]);
    });

    // Guests and the bot itself are in channels and are not on the roster. Not an error.
    it("passes over channel members the roster does not know, and alumni", async () => {
      const { service } = labWith([
        {
          id: "gone",
          name: "Gone",
          slack_user_id: "U-GONE",
          member_type: "alumni",
          calendar_email: "gone@x.test",
        },
      ]);
      const result = unwrap(
        await service.syncThemedMeetingInvites("cron", {
          meetings: MEETINGS,
          channels: [
            { channel: "meeting-causal-inference", slack_user_ids: ["U-GONE", "U-STRANGER"] },
          ],
          calendarId: "cal-1",
        }),
      );
      expect(result.invited).toEqual([]);
      expect(result.skipped).toEqual([]);
    });

    it("refuses to choose when one channel matches two meetings", async () => {
      const { service } = labWith([
        { id: "ada", name: "Ada", slack_user_id: "U-ADA", calendar_email: "ada@x.test" },
      ]);
      const result = unwrap(
        await service.syncThemedMeetingInvites("cron", {
          meetings: [
            { event_id: "a", summary: "Theme: Causal Inference" },
            { event_id: "b", summary: "Theme: Causal Inference (bi-weekly)" },
          ],
          channels: [{ channel: "meeting-causal-inference", slack_user_ids: ["U-ADA"] }],
          calendarId: "cal-1",
        }),
      );
      expect(result.invited).toEqual([]);
      expect(result.skipped[0]?.reason).toContain("matches 2 themed meetings");
    });
  });

  describe("per-project Slack channels", () => {
    function labWithProject(
      authors: Array<{ id: string; subgroup?: string; slack?: string; member_type?: string }>,
      paper: Record<string, unknown> = {},
    ) {
      const store = new AdminBotMemoryStore();
      const service = new AdminBotService(store, {
        executor: { execute: async () => ({ handled: true }) },
      });
      for (const author of authors) {
        unwrap(
          service.upsertLabMember({
            receives_nudges: true,
            id: author.id,
            name: author.id,
            privilege_level: "external_collaborator",
            ...(author.subgroup ? { collaborator_subgroup: author.subgroup } : {}),
            ...(author.member_type ? { member_type: author.member_type } : {}),
            ...(author.slack === undefined ? { slack_user_id: `U-${author.id}` } : {}),
          } as never),
        );
      }
      unwrap(
        service.upsertPaper({
          id: "p1",
          title: "Causal AI Scientist",
          alias: "CAIS",
          current_step: "brainstorming_docs",
          authors: authors.map((a) => a.id),
          author_links: authors.map((a) => ({ name: a.id, member_id: a.id })),
          ...paper,
        } as never),
      );
      return { service, store };
    }

    // The channel name comes from the alias somebody chose, so it is knowable from the record --
    // no directory lookup, and it does not change when the title does.
    it("names the channel from the project alias", () => {
      const { service } = labWithProject([{ id: "kim", subgroup: "coauthor_major" }]);
      const roster = service.projectChannelRoster();
      expect(roster).toHaveLength(1);
      expect(roster[0]?.channel).toBe("proj-cais");
      expect(roster[0]?.members.map((m) => m.member_id)).toEqual(["kim"]);
    });

    // The access matrix decides: coauthor-minor, coauthor-major and discussant/designer, nobody else.
    it("invites the subgroups the matrix names and no others", () => {
      const { service } = labWithProject([
        { id: "major", subgroup: "coauthor_major" },
        { id: "minor", subgroup: "coauthor_minor" },
        { id: "designer", subgroup: "coauthor_discussant_designer" },
        { id: "prof", subgroup: "external_prof" },
        { id: "acq", subgroup: "acquaintance" },
      ]);
      expect(service.projectChannelRoster()[0]?.members.map((m) => m.member_id)).toEqual([
        "designer",
        "major",
        "minor",
      ]);
    });

    // A slugged title would be long, wrong the moment the title changed, and not what anyone calls
    // the project. No alias, no channel.
    it("skips a project with no alias rather than guessing one", () => {
      const { service } = labWithProject([{ id: "kim", subgroup: "coauthor_major" }], {
        alias: undefined,
      });
      expect(service.projectChannelRoster()).toEqual([]);
    });

    it("leaves alumni out, and reports somebody with no Slack account", () => {
      const { service } = labWithProject([
        { id: "gone", subgroup: "coauthor_major", member_type: "alumni" },
        { id: "noslack", subgroup: "coauthor_major", slack: "" },
        { id: "here", subgroup: "coauthor_major" },
      ]);
      const row = service.projectChannelRoster()[0];
      expect(row?.members.map((m) => m.member_id)).toEqual(["here"]);
      expect(row?.skipped.map((s) => s.member_id)).toEqual(["noslack"]);
    });

    // Create first and every time: Slack's own name_taken is what says it already exists, which is
    // why this needs no directory of what channels there are.
    it("opens the channel, then invites into it", async () => {
      const { service, store } = labWithProject([{ id: "kim", subgroup: "coauthor_major" }]);
      const result = unwrap(await service.syncProjectChannels("cron"));

      expect(result.channels).toEqual([{ channel: "proj-cais", paper_id: "p1", invited: ["kim"] }]);
      const created = store.listProposalsByType("slack.create_channel")[0];
      expect(created?.proposed_payload).toMatchObject({ name: "proj-cais" });
      expect(created?.status).toBe("executed");
      expect(store.listProposalsByType("slack.invite_to_channel")[0]?.status).toBe("executed");
    });
  });

  describe("the recommendation-letter help channel", () => {
    const DAY = 24 * 60 * 60 * 1000;
    const iso = (offsetDays: number) => new Date(Date.now() + offsetDays * DAY).toISOString();

    /**
     * Requests are seeded through the store rather than through submitLogisticsRequest, because the
     * whole point of these tests is *when* a request settled, and setLogisticsRequestStatus stamps
     * `updated_at` with the wall clock. The store is the one place a chosen timestamp can go.
     */
    function labWithLetters(
      requests: Array<{ status: string; updated_at: string }>,
      member: Record<string, unknown> = {},
    ) {
      const store = new AdminBotMemoryStore();
      const service = new AdminBotService(store, {
        executor: { execute: async () => ({ handled: true }) },
      });
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "ada",
          name: "Ada Lovelace",
          privilege_level: "member",
          slack_user_id: "U-ADA",
          ...member,
        } as never),
      );
      for (const [index, request] of requests.entries()) {
        store.saveLogisticsRequest({
          id: `logreq_${index}`,
          kind: "recommendation_letters",
          member_id: "ada",
          member_name: "Ada Lovelace",
          schools: [{ school: "Example", letter_deadline: request.updated_at.slice(0, 10) }],
          status: request.status,
          submitted_at: request.updated_at,
          updated_at: request.updated_at,
        } as never);
      }
      return { service, store };
    }

    it("adds applicants near their letter deadline", () => {
      const { service } = labWithLetters([{ status: "submitted", updated_at: iso(-1) }]);
      const roster = service.recLetterChannelRoster();
      expect(roster.add.map((row) => row.member_id)).toEqual(["ada"]);
      expect(roster.remove).toEqual([]);
    });

    // The subtlety the window exists for. A season runs about two months across different school
    // deadlines, so one request closes while another is still open; reading the earliest settled
    // date would drop somebody in the middle of their own season.
    it("keeps applicants while any deadline window is active", () => {
      const { service } = labWithLetters([
        { status: "completed", updated_at: iso(-200) },
        { status: "submitted", updated_at: iso(-1) },
      ]);
      const roster = service.recLetterChannelRoster();
      expect(roster.add.map((row) => row.member_id)).toEqual(["ada"]);
      expect(roster.remove).toEqual([]);
    });

    it("measures expiry from the latest deadline window", () => {
      const { service } = labWithLetters([
        { status: "completed", updated_at: iso(-200) },
        { status: "completed", updated_at: iso(-60) },
      ]);
      // The latest deadline remains inside its three-calendar-month window.
      expect(service.recLetterChannelRoster().remove).toEqual([]);
      expect(service.recLetterChannelRoster().add.map((row) => row.member_id)).toEqual(["ada"]);

      const later = new Date(Date.now() + 40 * DAY).toISOString();
      expect(
        service.recLetterChannelRoster({ nowIso: later }).remove.map((row) => row.member_id),
      ).toEqual(["ada"]);
    });

    it("uses inclusive calendar-month boundaries and clamps month ends", () => {
      const { service, store } = labWithLetters([
        { status: "completed", updated_at: "2026-05-31T00:00:00Z" },
      ]);
      const request = store.listLogisticsRequests()[0]!;
      store.saveLogisticsRequest({
        ...request,
        schools: [
          {
            school: "Example",
            letter_deadline: "2026-05-31",
            letter_deadline_time: "12:00",
            deadline_timezone: "UTC",
          },
        ],
      });
      expect(service.recLetterChannelRoster({ nowIso: "2026-02-28T11:59:59Z" }).add).toEqual([]);
      expect(service.recLetterChannelRoster({ nowIso: "2026-02-28T12:00:00Z" }).add).toHaveLength(
        1,
      );
      expect(service.recLetterChannelRoster({ nowIso: "2026-08-31T12:00:00Z" }).add).toHaveLength(
        1,
      );
      expect(
        service.recLetterChannelRoster({ nowIso: "2026-08-31T12:00:01Z" }).remove[0]
          ?.window_ends_at,
      ).toBe("2026-08-31T12:00:00.000Z");
    });

    it("uses any school deadline and its timezone, without application-date fallback", () => {
      const { service, store } = labWithLetters([
        { status: "submitted", updated_at: "2026-01-01T00:00:00Z" },
      ]);
      const request = store.listLogisticsRequests()[0]!;
      store.saveLogisticsRequest({
        ...request,
        schools: [
          { school: "Old", letter_deadline: "2025-01-01" },
          {
            school: "Current",
            letter_deadline: "2026-06-01",
            letter_deadline_time: "09:00",
            deadline_timezone: "America/New_York",
          },
        ],
      });
      expect(service.recLetterChannelRoster({ nowIso: "2026-03-01T13:59:59Z" }).add).toEqual([]);
      expect(service.recLetterChannelRoster({ nowIso: "2026-03-01T14:00:00Z" }).add).toHaveLength(
        1,
      );
      store.saveLogisticsRequest({
        ...request,
        schools: [{ school: "Legacy", application_deadline: "2026-06-01" }],
      });
      expect(service.recLetterChannelRoster({ nowIso: "2026-06-01T00:00:00Z" }).add).toEqual([]);
      expect(service.recLetterChannelRoster({ nowIso: "2026-06-01T00:00:00Z" }).remove).toEqual([]);
      store.saveLogisticsRequest({
        ...request,
        schools: [{ school: "Invalid", letter_deadline: "2026-02-30" }],
      });
      expect(service.recLetterChannelRoster({ nowIso: "2026-03-01T00:00:00Z" }).add).toEqual([]);
    });

    it("does not invite declined or withdrawn applicants", () => {
      for (const status of ["declined", "withdrawn"]) {
        const { service } = labWithLetters([{ status, updated_at: iso(-1) }]);
        expect(service.recLetterChannelRoster().add).toEqual([]);
      }
    });

    it("skips a member with no Slack account rather than proposing anything", () => {
      const { service } = labWithLetters([{ status: "submitted", updated_at: iso(-1) }], {
        slack_user_id: "",
      });
      const roster = service.recLetterChannelRoster();
      expect(roster.add).toEqual([]);
      expect(roster.skipped[0]?.reason).toContain("slack_user_id");
    });

    // Invites go out; removals wait for a person. An unwanted invite is noise somebody can leave; a
    // wrong removal takes away a conversation they were in and is noticed only by its absence.
    it("executes invites but only proposes removals", async () => {
      const { service, store } = labWithLetters([
        { status: "submitted", updated_at: iso(-1) },
        { status: "completed", updated_at: iso(-200) },
      ]);
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "mei",
          name: "Mei Chen",
          privilege_level: "member",
          slack_user_id: "U-MEI",
        } as never),
      );
      store.saveLogisticsRequest({
        id: "logreq_old",
        kind: "recommendation_letters",
        member_id: "mei",
        member_name: "Mei Chen",
        schools: [{ school: "Example", letter_deadline: iso(-200).slice(0, 10) }],
        status: "completed",
        submitted_at: iso(-260),
        updated_at: iso(-200),
      } as never);

      const result = unwrap(await service.syncRecLetterChannel("cron"));
      expect(result.channel).toBe("help-rec-letters");
      expect(result.invited.map((row) => row.member_id)).toEqual(["ada"]);
      expect(result.removal_proposals.map((row) => row.member_id)).toEqual(["mei"]);

      const removal = store.listProposalsByType("slack.remove_from_channel")[0];
      expect(removal).toBeDefined();
      expect(removal?.status).not.toBe("executed");
      expect(removal?.approval_requirement?.requires_approval).toBe(true);
      // And the invite really did go, so the asymmetry is between the two and not a dead sweep.
      expect(store.listProposalsByType("slack.invite_to_channel")[0]?.status).toBe("executed");
    });

    // The sweep runs hourly. The roster is rebuilt from the request log rather than from who is in
    // the channel, so without this every run re-invited Ada and filed another removal card for Mei.
    it("files each move once, however often it runs", async () => {
      const { service, store } = labWithLetters([{ status: "submitted", updated_at: iso(-1) }]);
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "mei",
          name: "Mei Chen",
          privilege_level: "member",
          slack_user_id: "U-MEI",
        } as never),
      );
      store.saveLogisticsRequest({
        id: "logreq_old",
        kind: "recommendation_letters",
        member_id: "mei",
        member_name: "Mei Chen",
        schools: [{ school: "Example", letter_deadline: iso(-200).slice(0, 10) }],
        status: "completed",
        submitted_at: iso(-260),
        updated_at: iso(-200),
      } as never);

      unwrap(await service.syncRecLetterChannel("cron"));
      const again = unwrap(await service.syncRecLetterChannel("cron"));
      expect(again.invited).toEqual([]);
      expect(again.removal_proposals).toEqual([]);
      expect(store.listProposalsByType("slack.invite_to_channel")).toHaveLength(1);
      expect(store.listProposalsByType("slack.remove_from_channel")).toHaveLength(1);

      // An admin who turns the removal down has answered; the next run does not ask again.
      const removal = store.listProposalsByType("slack.remove_from_channel")[0]!;
      unwrap(service.removePending(removal.id, { actor: "admin" }));
      const afterReject = unwrap(await service.syncRecLetterChannel("cron"));
      expect(afterReject.removal_proposals).toEqual([]);
    });
  });

  // The alias becomes the project's Slack channel `proj-<alias>`, so it is stored in the shape that
  // name is read off directly rather than transformed at the point of use.
  it("stores a paper alias lowercased, and its start date, from a member write", () => {
    const service = new AdminBotService();
    unwrap(
      service.upsertLabMember({
        receives_nudges: true,
        id: "ada",
        name: "Ada Lovelace",
        privilege_level: "member",
      }),
    );
    const saved = unwrap(
      service.upsertOwnPaper("ada", {
        id: "causal-ai-scientist",
        title: "Causal AI Scientist",
        authors: ["Ada Lovelace"],
        alias: "CAIS",
        started_on: "2026-01-15",
      } as never),
    );
    expect(saved.alias).toBe("cais");
    expect(saved.started_on).toBe("2026-01-15");
    expect(adminBotProjectChannelName(saved.alias!)).toBe("proj-cais");
  });

  // Refused, not rewritten: "C.A.I.S. v2" would become "c-a-i-s-v2", which is a different name, and
  // an author should not discover what their channel was called after the fact.
  it("refuses an alias Slack could not take, and a malformed start date", () => {
    const service = new AdminBotService();
    const base = {
      id: "p1",
      title: "A paper",
      authors: ["Ada Lovelace"],
      current_step: "brainstorming_docs",
    };
    const badAlias = service.upsertPaper({ ...base, alias: "C.A.I.S. v2" } as never);
    expect(badAlias.ok).toBe(false);
    if (!badAlias.ok) {
      expect(badAlias.error.message).toContain("letters, digits and hyphens");
    }
    const badDate = service.upsertPaper({ ...base, started_on: "15/01/2026" } as never);
    expect(badDate.ok).toBe(false);
    if (!badDate.ok) {
      expect(badDate.error.message).toContain("2026-09-01");
    }
    // Absent stays fine: the alias is only insisted on by the creation form.
    expect(service.upsertPaper(base as never).ok).toBe(true);
  });

  it("lets a member self-edit availability and time off, and validates both", () => {
    const service = new AdminBotService();
    unwrap(
      service.upsertLabMember({
        receives_nudges: true,
        id: "sched",
        name: "Sched",
        privilege_level: "member",
      }),
    );

    const saved = unwrap(
      service.updateOwnProfile("sched", {
        availability: [
          { start: "2026-08-03", end: "2026-08-09", project: "Atlas", hours_per_week: 18 },
          // Sentinel project: declared spare capacity, not a real project.
          { start: "2026-08-10", end: "2026-08-16", project: "__open__", hours_per_week: 6 },
          // No project: the whole-term baseline shape.
          { start: "2026-09-01", end: "2026-12-01", hours_per_week: 12 },
        ],
        time_off: [
          { start: "2026-10-12", end: "2026-10-25", kind: "conference", availability: "partial" },
          { start: "2026-11-02", end: "2026-12-20", kind: "course_load", availability: "none" },
        ],
      }),
    );
    expect(saved.availability).toHaveLength(3);
    expect(saved.time_off?.[1]).toMatchObject({ kind: "course_load", availability: "none" });

    for (const bad of [
      { availability: [{ start: "2026-08-09", end: "2026-08-03", hours_per_week: 4 }] },
      { availability: [{ start: "03-08-2026", end: "2026-08-09", hours_per_week: 4 }] },
      { availability: [{ start: "2026-08-03", end: "2026-08-09", hours_per_week: 200 }] },
      { availability: "not-a-list" },
      {
        time_off: [
          { start: "2026-08-03", end: "2026-08-09", kind: "sabbatical", availability: "none" },
        ],
      },
      // availability is not derivable from kind, so an invalid state must be rejected outright.
      {
        time_off: [
          { start: "2026-08-03", end: "2026-08-09", kind: "vacation", availability: "maybe" },
        ],
      },
    ]) {
      expect(service.updateOwnProfile("sched", bad)).toMatchObject({ ok: false, status: 400 });
    }
  });

  it("lets a member register unreimbursed expenses, validates them, and hides them from others", () => {
    const service = new AdminBotService();
    unwrap(
      service.upsertLabMember({
        id: "spend",
        name: "Spend",
        privilege_level: "member",
      }),
    );
    const needs = [
      {
        category: "ai_subscription" as const,
        amount: 200,
        currency: "USD",
        description: "Agent API credits",
        pi_permission: "Yes, expense it",
      },
      // No amount yet: a rough registration may not have a number.
      { category: "travel" as const, description: "Train to the workshop" },
    ];
    const saved = unwrap(service.updateOwnProfile("spend", { financial_support_needs: needs }));
    expect(saved.financial_support_needs).toEqual(needs);
    // [] clears the list.
    expect(
      unwrap(service.updateOwnProfile("spend", { financial_support_needs: [] }))
        .financial_support_needs,
    ).toEqual([]);

    const row = { category: "other", description: "Books" };
    for (const bad of [
      "not-a-list",
      [{ ...row, category: "food" }],
      [{ ...row, description: "  " }],
      [{ ...row, amount: -5 }],
      [{ ...row, amount: "200" }],
      [{ ...row, currency: "dollars" }],
      [{ ...row, pi_permission: "x".repeat(501) }],
      Array.from({ length: 21 }, () => row),
    ]) {
      expect(
        service.updateOwnProfile("spend", {
          financial_support_needs: bad,
        } as never),
      ).toMatchObject({
        ok: false,
        status: 400,
      });
    }

    const record = {
      id: "spend",
      name: "Spend",
      financial_support_needs: needs,
    };
    expect(
      "financial_support_needs" in
        redactConfidentialMemberFields(record, {
          memberId: "bob",
          isAdmin: false,
        }),
    ).toBe(false);
    expect(
      redactConfidentialMemberFields(record, {
        memberId: "spend",
        isAdmin: false,
      }),
    ).toEqual(record);
    expect(
      redactConfidentialMemberFields(record, {
        memberId: "bob",
        isAdmin: true,
      }),
    ).toEqual(record);
  });

  // A deadline stated to the minute has to say on whose clock. The same digits read in Toronto and
  // Anywhere-on-Earth are seventeen hours apart, and a time stored without its zone cannot be
  // corrected later because nobody knows which one was meant -- so the pair is all-or-nothing.
  it("takes an exact cutoff on a milestone only as a time and a zone together", () => {
    const service = new AdminBotService();
    unwrap(
      service.upsertLabMember({
        receives_nudges: true,
        id: "clock",
        name: "Clock",
        privilege_level: "member",
      }),
    );

    const saved = unwrap(
      service.updateOwnProfile("clock", {
        milestones: [
          { date: "2027-06-12", label: "Camera ready", time: "17:00", timezone: "America/Toronto" },
        ],
      }),
    );
    expect(saved.milestones?.[0]).toMatchObject({ time: "17:00", timezone: "America/Toronto" });

    for (const bad of [
      { milestones: [{ date: "2027-06-12", label: "Deadline", time: "17:00" }] },
      { milestones: [{ date: "2027-06-12", label: "Deadline", timezone: "America/Toronto" }] },
      { milestones: [{ date: "2027-06-12", label: "Deadline", time: "5pm", timezone: "UTC" }] },
      // Seconds are not accepted: nothing here is stated to the second, and allowing them would
      // mean two spellings of the same minute.
      {
        milestones: [{ date: "2027-06-12", label: "Deadline", time: "17:00:00", timezone: "UTC" }],
      },
      { milestones: [{ date: "2027-06-12", label: "Deadline", time: "25:00", timezone: "UTC" }] },
      // Asked of Intl rather than checked against a bundled list, which would go stale.
      { milestones: [{ date: "2027-06-12", label: "Deadline", time: "17:00", timezone: "EST5" }] },
    ]) {
      expect(service.updateOwnProfile("clock", bad)).toMatchObject({ ok: false, status: 400 });
    }
  });

  it("accepts board-linked milestones, refreshes their copy and rejects unknown ids", () => {
    const service = new AdminBotService();
    // An exact-time row: a date-only row is labelled "(time unknown)", so the copy would differ.
    const deadline = DEADLINE_VENUES.find(
      (entry) => entry.link && entry.deadline_time_precision !== "date_only",
    )!;
    unwrap(
      service.upsertLabMember({
        receives_nudges: true,
        id: "linked",
        name: "Linked",
        privilege_level: "member",
      }),
    );

    const saved = unwrap(
      service.updateOwnProfile("linked", {
        milestones: [
          {
            deadline_id: deadline.deadline_id,
            date: "2000-01-01",
            label: "Stale copy",
            time: "00:00",
            timezone: "UTC",
          },
        ],
      }),
    );
    expect(saved.milestones?.[0]).toMatchObject({
      deadline_id: deadline.deadline_id,
      date: deadline.deadline_aoe.slice(0, 10),
      label: deadline.name,
      time: deadline.deadline_aoe.slice(11, 16),
      timezone: "Etc/GMT+12",
    });
    expect(
      service.updateOwnProfile("linked", {
        milestones: [{ deadline_id: "not_on_the_board", date: "2027-01-01", label: "Unknown" }],
      }),
    ).toMatchObject({ ok: false, status: 400 });
  });

  // A partial row used to be "around, but less" with no number attached, which no chart could draw
  // and no admin could plan against.
  it("takes hours on a partial time-off row and refuses them on a whole-day one", () => {
    const service = new AdminBotService();
    unwrap(
      service.upsertLabMember({
        receives_nudges: true,
        id: "hours",
        name: "Hours",
        privilege_level: "member",
      }),
    );

    const saved = unwrap(
      service.updateOwnProfile("hours", {
        time_off: [
          {
            start: "2026-09-08",
            end: "2026-12-05",
            kind: "course_load",
            availability: "partial",
            hours_per_week: 12,
          },
        ],
      }),
    );
    expect(saved.time_off?.[0]?.hours_per_week).toBe(12);

    for (const bad of [
      {
        time_off: [
          {
            start: "2026-09-08",
            end: "2026-12-05",
            kind: "course_load" as const,
            availability: "partial" as const,
            hours_per_week: 200,
          },
        ],
      },
      // A whole-day row zeroes the week by definition; hours on it would be stored and never read.
      {
        time_off: [
          {
            start: "2026-12-24",
            end: "2027-01-02",
            kind: "vacation" as const,
            availability: "none" as const,
            hours_per_week: 4,
          },
        ],
      },
    ]) {
      expect(service.updateOwnProfile("hours", bad)).toMatchObject({ ok: false, status: 400 });
    }
  });

  it("lets a member self-edit milestones, links and the non-Jinesis time-off kinds", () => {
    const service = new AdminBotService();
    unwrap(
      service.upsertLabMember({
        receives_nudges: true,
        id: "plan",
        name: "Plan",
        privilege_level: "member",
      }),
    );

    const saved = unwrap(
      service.updateOwnProfile("plan", {
        availability: [
          {
            start: "2026-09-01",
            end: "2026-12-01",
            project: "Atlas",
            hours_per_week: 12,
            link: "https://example.com/board",
          },
        ],
        time_off: [
          // The two kinds added for the time-availability tab, plus a member's own name for the
          // category that does not fit the closed list.
          { start: "2026-12-24", end: "2027-01-02", kind: "personal", availability: "none" },
          {
            start: "2026-09-08",
            end: "2026-12-05",
            kind: "other_project",
            availability: "partial",
          },
          {
            start: "2026-10-13",
            end: "2026-10-17",
            kind: "other",
            availability: "none",
            label: "Reading week",
            link: "https://example.com/syllabus",
          },
        ],
        milestones: [
          { date: "2027-06-12", label: "Graduation" },
          { date: "2026-11-03", label: "Thesis draft", link: "https://example.com/thesis" },
        ],
      }),
    );
    expect(saved.milestones).toHaveLength(2);
    expect(saved.time_off?.[2]).toMatchObject({ label: "Reading week", kind: "other" });
    expect(saved.availability?.[0]?.link).toBe("https://example.com/board");

    for (const bad of [
      { milestones: "not-a-list" },
      { milestones: [{ date: "12-06-2027", label: "Graduation" }] },
      // A milestone with no label is an unexplained mark on someone's timeline.
      { milestones: [{ date: "2027-06-12", label: "   " }] },
      { milestones: [{ date: "2027-06-12", label: "Graduation", link: "not-a-url" }] },
      // Rendered as anchors, so anything but https is refused rather than left to the renderer.
      { milestones: [{ date: "2027-06-12", label: "Graduation", link: "http://example.com" }] },
      {
        availability: [
          {
            start: "2026-09-01",
            end: "2026-12-01",
            hours_per_week: 4,
            link: "javascript:alert(1)",
          },
        ],
      },
      {
        time_off: [
          {
            start: "2026-10-13",
            end: "2026-10-17",
            kind: "other",
            availability: "none",
            label: "x".repeat(121),
          },
        ],
      },
    ]) {
      expect(service.updateOwnProfile("plan", bad)).toMatchObject({ ok: false, status: 400 });
    }
  });

  it("restricts the availability doc link to https Google Docs or Drive hosts", () => {
    const service = new AdminBotService();
    unwrap(
      service.upsertLabMember({
        receives_nudges: true,
        id: "doc",
        name: "Doc",
        privilege_level: "member",
      }),
    );

    const saved = unwrap(
      service.updateOwnProfile("doc", {
        availability_doc_url: "https://docs.google.com/document/d/abc123/edit",
      }),
    );
    expect(saved.availability_doc_url).toBe("https://docs.google.com/document/d/abc123/edit");

    // Empty clears the link; the importer just skips members without one.
    expect(
      unwrap(service.updateOwnProfile("doc", { availability_doc_url: "" })).availability_doc_url,
    ).toBe("");

    // The importer fetches this URL with the AdminBot's own Google credentials, so anything off
    // the allowlist would turn a self-editable profile field into a fetch primitive.
    for (const bad of [
      "http://docs.google.com/document/d/abc123",
      "https://evil.example.com/document/d/abc123",
      "https://docs.google.com.evil.example.com/d/abc",
      "file:///etc/passwd",
      "not a url",
      "https://169.254.169.254/latest/meta-data/",
      42,
    ]) {
      expect(service.updateOwnProfile("doc", { availability_doc_url: bad })).toMatchObject({
        ok: false,
        status: 400,
      });
    }
  });

  it("saves an OpenReview id shaped like a real tilde id and rejects everything else", () => {
    const service = new AdminBotService();
    unwrap(
      service.upsertLabMember({
        receives_nudges: true,
        id: "or",
        name: "OR",
        privilege_level: "member",
      }),
    );

    const saved = unwrap(service.updateOwnProfile("or", { openreview_id: "~Jane_Doe1" }));
    expect(saved.openreview_id).toBe("~Jane_Doe1");

    expect(unwrap(service.updateOwnProfile("or", { openreview_id: "" })).openreview_id).toBe("");

    for (const bad of [
      "Jane_Doe1", // missing the leading tilde
      "~Jane_Doe", // missing the disambiguating digit
      "https://openreview.net/profile?id=~Jane_Doe1", // the URL, not the id
      42,
    ]) {
      expect(service.updateOwnProfile("or", { openreview_id: bad })).toMatchObject({
        ok: false,
        status: 400,
      });
    }
  });

  it("validates each social link against its own platform's URL shape", () => {
    const service = new AdminBotService();
    unwrap(
      service.upsertLabMember({
        receives_nudges: true,
        id: "social",
        name: "Social",
        privilege_level: "member",
      }),
    );

    const saved = unwrap(
      service.updateOwnProfile("social", {
        github_url: "https://github.com/octocat",
        twitter_url: "https://x.com/octocat",
        linkedin_url: "https://www.linkedin.com/in/octocat",
        scholar_url: "https://scholar.google.com/citations?user=abc123",
        acl_anthology_url: "https://aclanthology.org/people/jane-doe/",
        cv_url: "https://example.com/jane-doe-cv.pdf",
        intake_form_url: "https://docs.google.com/forms/d/e/1FAIpQLSc/viewform?edit2=2_ABaOnud",
      }),
    );
    expect(saved.github_url).toBe("https://github.com/octocat");
    expect(saved.twitter_url).toBe("https://x.com/octocat");
    expect(saved.linkedin_url).toBe("https://www.linkedin.com/in/octocat");
    expect(saved.scholar_url).toBe("https://scholar.google.com/citations?user=abc123");
    expect(saved.acl_anthology_url).toBe("https://aclanthology.org/people/jane-doe/");
    expect(
      unwrap(service.updateOwnProfile("social", { acl_anthology_url: "" })).acl_anthology_url,
    ).toBe("");
    expect(saved.cv_url).toBe("https://example.com/jane-doe-cv.pdf");
    expect(saved.intake_form_url).toContain("docs.google.com/forms/");

    // Empty clears each link.
    expect(unwrap(service.updateOwnProfile("social", { github_url: "" })).github_url).toBe("");

    for (const bad of [
      { acl_anthology_url: "https://example.com/people/jane-doe/" },
      { acl_anthology_url: "https://aclanthology.org/2026.acl-long.1/" },
      { acl_anthology_url: "http://aclanthology.org/people/jane-doe/" },
      { twitter_url: "https://github.com/octocat" }, // GitHub link in the Twitter field
      { linkedin_url: "https://linkedin.com/company/openai" }, // company page, not a personal profile
      { scholar_url: "https://scholar.google.com/citations" }, // missing ?user=
      { scholar_url: "http://scholar.google.com/citations?user=abc123" }, // not https
      // Only the member's own Forms response link belongs here; a stray link filed under it would
      // read on the profile as "these are their intake answers" when it is nothing of the sort.
      { intake_form_url: "https://example.com/my-answers" },
      { intake_form_url: "https://docs.google.com/document/d/abc/edit" },
    ]) {
      expect(service.updateOwnProfile("social", bad)).toMatchObject({ ok: false, status: 400 });
    }
  });

  it("takes a Google Drive folder for the 1:1 folder link and nothing else", () => {
    const service = new AdminBotService();
    unwrap(
      service.upsertLabMember({
        receives_nudges: true,
        id: "oneone",
        name: "One One",
        privilege_level: "member",
      }),
    );

    const folder = "https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQrStUvWxYz";
    expect(
      unwrap(service.updateOwnProfile("oneone", { one_on_one_folder_url: folder }))
        .one_on_one_folder_url,
    ).toBe(folder);

    // The address bar's multi-account form is the same folder, and is what most people copy.
    const multiAccount = "https://drive.google.com/drive/u/1/folders/1AbCdEfGhIjKlMnOpQrStUvWxYz";
    expect(
      unwrap(service.updateOwnProfile("oneone", { one_on_one_folder_url: multiAccount }))
        .one_on_one_folder_url,
    ).toBe(multiAccount);

    // A query string is how Drive's own Share dialog hands the link over.
    expect(
      unwrap(
        service.updateOwnProfile("oneone", {
          one_on_one_folder_url: `${folder}?usp=drive_link`,
        }),
      ).one_on_one_folder_url,
    ).toBe(`${folder}?usp=drive_link`);

    // Empty clears it, like every other link on the record.
    expect(
      unwrap(service.updateOwnProfile("oneone", { one_on_one_folder_url: "" }))
        .one_on_one_folder_url,
    ).toBe("");

    for (const bad of [
      // The notes from one meeting, filed as if they were the series.
      "https://docs.google.com/document/d/abc/edit",
      // A Drive file, not a Drive folder.
      "https://drive.google.com/file/d/1AbCdEf/view",
      // Right host, wrong route.
      "https://drive.google.com/drive/my-drive",
      // A folder somewhere that is not Drive.
      "https://dropbox.com/drive/folders/1AbCdEf",
      "http://drive.google.com/drive/folders/1AbCdEf",
      "not a url",
    ]) {
      expect(service.updateOwnProfile("oneone", { one_on_one_folder_url: bad })).toMatchObject({
        ok: false,
        status: 400,
      });
    }

    // The rejection has to name the actual mistake: the default shape message talks about
    // usernames, which tells somebody who pasted a Doc nothing they can act on.
    const rejected = service.updateOwnProfile("oneone", {
      one_on_one_folder_url: "https://docs.google.com/document/d/abc/edit",
    });
    expect(rejected.ok).toBe(false);
    expect(rejected.ok ? "" : rejected.error.message).toContain("Drive folder");
  });

  it("prefers a @cs.toronto.edu email but stores whatever address the lab actually has", () => {
    const service = new AdminBotService();

    const student = unwrap(
      service.upsertLabMember({
        receives_nudges: true,
        id: "student",
        name: "Student",
        privilege_level: "member",
        email: "student@cs.toronto.edu",
      }),
    );
    expect(student.email).toBe("student@cs.toronto.edu");

    // Members routinely arrive with a CMU or ETH address months before a departmental account
    // exists. Refusing it left the record blank, which is worse than storing the address that
    // works -- nothing downstream depends on the domain, and vectorRosterEmail still prefers the
    // cs one when a member carries both.
    const incoming = unwrap(
      service.upsertLabMember({
        receives_nudges: true,
        id: "incoming",
        name: "Incoming",
        privilege_level: "member",
        email: "korinna@cmu.edu",
      }),
    );
    expect(incoming.email).toBe("korinna@cmu.edu");

    const collaborator = unwrap(
      service.upsertLabMember({
        receives_nudges: true,
        id: "collab",
        name: "Collaborator",
        privilege_level: "external_collaborator",
        email: "collab@otheruni.edu",
      }),
    );
    expect(collaborator.email).toBe("collab@otheruni.edu");
  });

  it("still refuses something that is not an email address at all", () => {
    // Dropping the domain rule must not drop the format check with it. It also closes a gap: the
    // old rule short-circuited for external collaborators, so their addresses were never checked.
    const service = new AdminBotService();
    for (const privilege_level of ["member", "external_collaborator"] as const) {
      expect(
        service.upsertLabMember({
          receives_nudges: true,
          id: `bad-${privilege_level}`,
          name: "Bad",
          privilege_level,
          email: "not-an-email",
        }),
      ).toMatchObject({ ok: false, status: 400 });
    }
  });

  it("re-saving an unrelated field does not re-trigger email validation", () => {
    const service = new AdminBotService();
    unwrap(
      service.upsertLabMember({
        receives_nudges: true,
        id: "resave",
        name: "Resave",
        privilege_level: "member",
        email: "resave@cs.toronto.edu",
      }),
    );

    // Sending the same email back alongside an unrelated change must not fail just because
    // upsertLabMember re-validates the whole merged record on every call.
    const saved = unwrap(service.updateOwnProfile("resave", { location: "Toronto" }));
    expect(saved.location).toBe("Toronto");
    expect(saved.email).toBe("resave@cs.toronto.edu");
  });

  it("saves a calendar email in any domain, since Google Calendar is rarely the university address", () => {
    const service = new AdminBotService();
    unwrap(
      service.upsertLabMember({
        receives_nudges: true,
        id: "cal",
        name: "Cal",
        privilege_level: "member",
        email: "cal@cs.toronto.edu",
      }),
    );

    const saved = unwrap(
      service.updateOwnProfile("cal", { calendar_email: "cal.personal@gmail.com" }),
    );
    expect(saved.calendar_email).toBe("cal.personal@gmail.com");

    expect(service.updateOwnProfile("cal", { calendar_email: "not an email" })).toMatchObject({
      ok: false,
      status: 400,
    });
  });

  it("moves availability_updated_at only when the schedule content actually changes", () => {
    // The stamp is an ISO string, so consecutive saves in the same millisecond are
    // indistinguishable; the clock has to advance for "did it move" to mean anything.
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-08-01T00:00:00Z"));
      const service = new AdminBotService();
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "stamp",
          name: "Stamp",
          privilege_level: "member",
        }),
      );

      const first = unwrap(
        service.updateOwnProfile("stamp", {
          availability: [{ start: "2026-08-03", end: "2026-08-09", hours_per_week: 10 }],
        }),
      );
      expect(first.availability_updated_at).toBe("2026-08-01T00:00:00.000Z");

      // An unrelated profile save must not reset the staleness badge, or a member who stopped
      // updating their hours would look current.
      vi.setSystemTime(new Date("2026-08-02T00:00:00Z"));
      const unrelated = unwrap(service.updateOwnProfile("stamp", { location: "Zurich" }));
      expect(unrelated.availability_updated_at).toBe(first.availability_updated_at);

      // Re-sending an identical schedule is not a change either.
      const resent = unwrap(
        service.updateOwnProfile("stamp", {
          availability: [{ start: "2026-08-03", end: "2026-08-09", hours_per_week: 10 }],
        }),
      );
      expect(resent.availability_updated_at).toBe(first.availability_updated_at);

      vi.setSystemTime(new Date("2026-08-03T00:00:00Z"));
      const changed = unwrap(
        service.updateOwnProfile("stamp", {
          availability: [{ start: "2026-08-03", end: "2026-08-09", hours_per_week: 12 }],
        }),
      );
      expect(changed.availability_updated_at).toBe("2026-08-03T00:00:00.000Z");
    } finally {
      vi.useRealTimers();
    }
  });

  it("defaults a new lab member without an explicit tier to external_collaborator", () => {
    const service = new AdminBotService();
    const member = unwrap(
      service.upsertLabMember({
        receives_nudges: true,
        id: "unspecified-member",
        name: "Unspecified Member",
      }),
    );

    expect(member.privilege_level).toBe("external_collaborator");
    expect(member.access).toContainEqual({
      service: "google_drive",
      access: "view",
      scope: "shared paper folders",
    });
  });

  it("does not attach a computed timeline to listed papers or due nudges", () => {
    const service = new AdminBotService();
    unwrap(
      service.upsertPaper({
        id: "paper-timeline",
        title: "Paper Timeline",
        authors: ["alice"],
        current_step: "social_posts",
        reminder: {
          status: "waiting_on_authors",
          next_nudge_at: "2026-06-01T00:00:00.000Z",
        },
      }),
    );

    // Readers derive the step label and progress from `current_step` (contracts/paper-progress),
    // so the ~2 KB per-paper timeline is not part of any list response.
    const [paper] = unwrap(service.listPapers()).papers;
    expect(paper?.current_step).toBe("social_posts");
    expect(paper).not.toHaveProperty("timeline");
    const [nudge] = unwrap(service.listPaperNudges("2026-06-02T00:00:00.000Z")).nudges;
    expect(nudge).toMatchObject({ paper_id: "paper-timeline", step: "social_posts" });
    expect(nudge).not.toHaveProperty("timeline");
  });
  // The arXiv password is a credential. Its home is the `arxiv_paper_password` slot, whose read is
  // redacted for anyone who is not an author or an admin; as an artifact it went to every member.
  it("refuses the arXiv password as a paper artifact, from admins and members alike", () => {
    const service = new AdminBotService();
    const paper = {
      id: "pw",
      title: "Password",
      authors: ["alice"],
      current_step: "arxiv_polish" as const,
      artifacts: { arxiv_paper_password: "ab12cd" } as never,
    };
    expect(service.upsertPaper(paper)).toMatchObject({
      ok: false,
      status: 400,
      error: { message: expect.stringContaining("/papers/:id/slots/arxiv_paper_password") },
    });
    expect(unwrap(service.listPapers()).papers).toEqual([]);
  });

  it("never returns a stored arXiv password or timeline, and keeps a legacy one intact", () => {
    const store = new AdminBotMemoryStore();
    const service = new AdminBotService(store);
    unwrap(
      service.upsertPaper({
        id: "legacy",
        title: "Legacy",
        authors: ["alice"],
        current_step: "arxiv_polish",
        artifacts: { arxiv_url: "https://arxiv.org/abs/2601.00001" },
      }),
    );
    // A record written before the slot existed, and one a client saved its old timeline back onto.
    const stored = store.getPaper("legacy")!;
    store.savePaper({
      ...stored,
      artifacts: { ...stored.artifacts, arxiv_paper_password: "ab12cd" },
      timeline: { progress_percent: 56 },
    } as never);

    const listed = unwrap(service.listPapers({ limit: 10, offset: 0 })).papers[0];
    expect(listed?.artifacts).toEqual({ arxiv_url: "https://arxiv.org/abs/2601.00001" });
    expect(listed).not.toHaveProperty("timeline");
    const cycle = unwrap(service.listPaperSlots("legacy", { isAdmin: true })).paper;
    expect(cycle.artifacts).not.toHaveProperty("arxiv_paper_password");
    expect(cycle).not.toHaveProperty("timeline");

    // Re-saving what the store holds is not a write of the password: it is carried, not refused,
    // and not returned. The timeline is dropped on the way in.
    const saved = unwrap(service.upsertPaper({ ...store.getPaper("legacy")!, title: "Renamed" }));
    expect(saved.artifacts).not.toHaveProperty("arxiv_paper_password");
    expect(saved).not.toHaveProperty("timeline");
    expect(store.getPaper("legacy")).toMatchObject({
      title: "Renamed",
      artifacts: { arxiv_paper_password: "ab12cd" },
    });
    expect(store.getPaper("legacy")).not.toHaveProperty("timeline");
    // Changing it through the record is still refused.
    expect(
      service.upsertPaper({
        ...store.getPaper("legacy")!,
        artifacts: { arxiv_paper_password: "zz99zz" } as never,
      }),
    ).toMatchObject({ ok: false, status: 400 });
  });

  it("pages one author's papers with that author's total, not the lab's", () => {
    const store = new AdminBotMemoryStore();
    const service = new AdminBotService(store);
    for (const [id, memberId] of [
      ["p1", "ada"],
      ["p2", "ada"],
      ["p3", "bob"],
    ] as const) {
      store.savePaper({
        id,
        title: id,
        authors: [memberId],
        author_links: [{ name: memberId, member_id: memberId }],
        current_step: "overleaf_writing",
        created_at: "2026-09-01T00:00:00.000Z",
        updated_at: "2026-09-01T00:00:00.000Z",
      });
    }
    const page = unwrap(service.listPapers({ limit: 1, offset: 0, authorMemberId: "ada" }));
    expect(page.papers.map((paper) => paper.id)).toEqual(["p1"]);
    expect(page.total).toBe(2);
  });

  it("deletes paper records and records an audit event", () => {
    const service = new AdminBotService();
    unwrap(
      service.upsertPaper({
        id: "paper-delete",
        title: "Paper Delete",
        authors: ["alice"],
        current_step: "submission",
      }),
    );

    expect(unwrap(service.deletePaper("paper-delete"))).toEqual({
      deleted: true,
      paper_id: "paper-delete",
    });
    expect(unwrap(service.listPapers()).papers).toEqual([]);
    expect(service.deletePaper("paper-delete")).toEqual({
      ok: false,
      status: 404,
      error: { message: "paper not found: paper-delete" },
    });
    // The paper id lives in details now, not in `actor`. `actor` names the person who deleted it,
    // and this call named nobody -- an unattributed delete stays visibly unattributed rather than
    // recording the paper as having deleted itself.
    expect(service.listAuditEvents()).toContainEqual(
      expect.objectContaining({
        type: "paper.deleted",
        details: expect.objectContaining({ paper_id: "paper-delete" }),
      }),
    );
    const deleted = service.listAuditEvents().filter((event) => event.type === "paper.deleted");
    expect(deleted.at(-1)?.actor).toBeUndefined();
  });

  it("uses settings defaults for paper escalation", () => {
    const service = new AdminBotService();
    unwrap(
      service.updateSettings({
        paper_escalation_business_days: 2,
        head_professor_member_id: "zhijing",
      }),
    );
    const paper = unwrap(
      service.upsertPaper({
        id: "paper-settings",
        title: "Paper Settings",
        authors: ["alice"],
        current_step: "overleaf_writing",
        reminder: {
          status: "waiting_on_authors",
          last_author_dm_at: "2026-06-01T12:00:00.000Z",
        },
      }),
    );

    expect(paper.reminder).toMatchObject({
      escalation_after_business_days: 2,
      head_professor_member_id: "zhijing",
    });
    expect(unwrap(service.listPaperNudges("2026-06-03T12:00:00.000Z")).nudges).toEqual([
      expect.objectContaining({
        type: "head_professor_escalation",
        recipients: ["zhijing"],
        business_days_since_author_dm: 2,
      }),
    ]);
  });

  it("escalates paper reminders to the head professor after three business days", () => {
    const service = new AdminBotService();
    unwrap(
      service.upsertPaper({
        id: "paper-1",
        title: "Causal Garden Planning",
        authors: ["alice", "bob"],
        current_step: "arxiv_polish",
        artifacts: {
          overleaf_view_url: "https://overleaf.example/view",
          google_drive_pdf_url: "https://drive.example/pdf",
        },
        reminder: {
          status: "waiting_on_authors",
          last_author_dm_at: "2026-06-01T12:00:00.000Z",
          escalation_after_business_days: 3,
          head_professor_member_id: "zhijing",
        },
      }),
    );

    expect(unwrap(service.listPaperNudges("2026-06-03T12:00:00.000Z")).nudges).toEqual([
      expect.objectContaining({
        type: "author_nudge",
        paper_id: "paper-1",
        title: "Causal Garden Planning",
        step: "arxiv_polish",
        recipients: ["alice", "bob"],
        message: 'Remind authors to complete arxiv_polish for "Causal Garden Planning".',
      }),
    ]);
    expect(unwrap(service.listPaperNudges("2026-06-04T12:00:00.000Z")).nudges).toEqual([
      expect.objectContaining({
        type: "head_professor_escalation",
        recipients: ["zhijing"],
        business_days_since_author_dm: 3,
      }),
    ]);
  });

  it("does not escalate paper reminders after an author reply", () => {
    const service = new AdminBotService();
    unwrap(
      service.upsertPaper({
        id: "paper-2",
        title: "Paper With Reply",
        authors: ["alice"],
        current_step: "slide_making",
        reminder: {
          status: "waiting_on_authors",
          last_author_dm_at: "2026-06-01T12:00:00.000Z",
          last_author_reply_at: "2026-06-02T12:00:00.000Z",
          head_professor_member_id: "zhijing",
        },
      }),
    );

    expect(unwrap(service.listPaperNudges("2026-06-08T12:00:00.000Z")).nudges).toEqual([]);
  });

  it("signs every nudge AdminBot and strips the sending admin's own sign-off", async () => {
    const executor = { execute: vi.fn(async () => ({ handled: true })) };
    const service = new AdminBotService(undefined, { executor });
    unwrap(service.upsertLabMember({ id: "admin-1", name: "Ayush Nangia" }));
    unwrap(
      service.upsertLabMember({
        receives_nudges: true,
        id: "m1",
        name: "M One",
        slack_user_id: "U1",
      }),
    );

    const result = unwrap(
      await service.sendMemberNudge(
        {
          channel: "slack",
          recipient_member_ids: ["m1"],
          message: "Hi, this is Ayush. Please upload the slides.\n\nThanks,\nAyush",
        },
        "admin-1",
      ),
    );

    const sent = String(result.created[0]?.proposed_payload.message);
    expect(sent).not.toContain("Ayush");
    expect(sent).toContain("Please upload the slides.");
    expect(sent.endsWith("-- AdminBot")).toBe(true);
    // The message hides who pressed send; the audit row still records it.
    const audit = service.listAuditEvents().find((event) => event.type === "member_nudge.sent");
    expect(audit).toMatchObject({ actor: "admin-1", details: { personal_sign_off_removed: true } });
  });

  it("sends a member nudge over Slack immediately (no approval step), skipping members without a slack_user_id", async () => {
    const executor = { execute: vi.fn(async () => ({ handled: true })) };
    const service = new AdminBotService(undefined, { executor });
    unwrap(
      service.upsertLabMember({
        receives_nudges: true,
        id: "with-slack",
        name: "With Slack",
        slack_user_id: "U1",
      }),
    );
    unwrap(service.upsertLabMember({ receives_nudges: true, id: "no-slack", name: "No Slack" }));

    const result = unwrap(
      await service.sendMemberNudge(
        {
          channel: "slack",
          recipient_member_ids: ["with-slack", "no-slack", "missing"],
          message: "Reminder: submit your progress update.",
        },
        "admin-1",
      ),
    );

    expect(result.created).toHaveLength(1);
    expect(result.created[0]).toMatchObject({
      type: "member_nudge.send",
      // Auto-approved and executed inline — never sits in Pending actions awaiting approval.
      status: "executed",
      approval_requirement: { requires_approval: false },
      target: { recipientMemberId: "with-slack" },
      proposed_payload: {
        channel: "slack",
        target: "U1",
        // The portal link goes under every outbound nudge, and AdminBot signs it -- see
        // sendMemberNudge and nudge-format.ts.
        message:
          "Reminder: submit your progress update.\n\n<https://admin.safe.eu|Open AdminBot>\n\n-- AdminBot",
      },
    });
    expect(executor.execute).toHaveBeenCalledTimes(1);
    expect(result.skipped).toEqual([
      { member_id: "no-slack", reason: "member has no slack_user_id" },
      { member_id: "missing", reason: "member not found" },
    ]);
    expect(service.listAuditEvents().map((event) => event.type)).toContain("member_nudge.sent");
  });

  // The allowlist. The roster is not a list of lab members -- it carries coauthors at other
  // institutions, people interviewed once, and 92 rows with no member type at all, and every one of
  // them was being DMed because eligibility was opt-out. Checked here rather than in the sweeps
  // because here is the one place all fifteen of them pass through.
  describe("nudge list", () => {
    async function nudge(service: AdminBotService, id: string) {
      return unwrap(
        await service.sendMemberNudge(
          { channel: "slack", recipient_member_ids: [id], message: "Ping." },
          "admin-1",
        ),
      );
    }

    function labWith(member: Record<string, unknown>): AdminBotService {
      const service = new AdminBotService(undefined, {
        executor: { execute: vi.fn(async () => ({ handled: true })) },
      });
      unwrap(service.upsertLabMember(member as never));
      return service;
    }

    it("says nothing to somebody nobody put on it", async () => {
      const service = labWith({ id: "guest", name: "Guest Coauthor", slack_user_id: "U1" });
      const result = await nudge(service, "guest");
      expect(result.created).toEqual([]);
      expect(result.skipped).toEqual([
        { member_id: "guest", reason: "member is not on the nudge list" },
      ]);
    });

    // Not even the in-app copy. A portal notification is still AdminBot addressing somebody, and
    // the dashboard would nag them with it on their next sign-in.
    it("files no notification for somebody it may not write to", async () => {
      const service = labWith({ id: "guest", name: "Guest Coauthor", slack_user_id: "U1" });
      await nudge(service, "guest");
      expect(unwrap(service.listMemberNotifications("guest")).notifications).toEqual([]);
    });

    it("sends to somebody the lab added", async () => {
      const service = labWith({
        id: "mei",
        name: "Mei Chen",
        slack_user_id: "U1",
        receives_nudges: true,
      });
      expect((await nudge(service, "mei")).created).toHaveLength(1);
    });

    // Off the list is a decision, not a gap: an admin who removed somebody must not have them
    // quietly restored by anything that writes the record afterwards.
    it("treats an explicit false as off", async () => {
      const service = labWith({
        id: "mei",
        name: "Mei Chen",
        slack_user_id: "U1",
        receives_nudges: false,
      });
      expect((await nudge(service, "mei")).created).toEqual([]);
    });

    // Row 7 of the access design sheet, applied: an access level with no portal is an access level
    // that cannot act on a nudge, so those people are written *off* the list rather than left
    // merely absent from it.
    it("silences the access levels that have no portal to act in", () => {
      const service = new AdminBotService();
      for (const [id, type] of [
        ["acq", "acquaintance"],
        ["minor", "coauthor-minor"],
        ["prof", "external-prof"],
        ["seen-once", "interviewee"],
      ] as const) {
        unwrap(service.upsertLabMember({ id, name: id, member_type: type }));
      }
      const result = unwrap(
        service.seedNudgeListFromMemberTypes({ actor: "admin-1", dryRun: false }),
      );
      expect(result.silenced.toSorted()).toEqual(["acq", "minor", "prof", "seen-once"]);
      expect(
        unwrap(service.listLabMembers()).members.every(
          (member) => member.receives_nudges === false,
        ),
      ).toBe(true);
    });

    // Ten days after the welcome, not with it. The delay is measured off the welcome's own audit
    // row, so there is no queue table to fall out of step with it.
    it("holds an alumnus's Slack invitation until the tenth day", () => {
      const service = labWith({
        id: "yuen",
        name: "Yuen Chen",
        email: "yuen@example.com",
        member_type: "alumni",
        receives_nudges: true,
      });
      service.recordOnboardingGuideSent({
        actor: "admin-1",
        template_id: "alumni",
        email: "yuen@example.com",
        sent: true,
      });

      const day = 24 * 60 * 60 * 1000;
      const now = Date.now();
      expect(
        service.dueAlumniSlackInvites({
          nowIso: new Date(now + 9 * day).toISOString(),
        }),
      ).toEqual([]);

      const due = service.dueAlumniSlackInvites({
        nowIso: new Date(now + 11 * day).toISOString(),
      });
      expect(due.map((entry) => entry.member_id)).toEqual(["yuen"]);
      expect(due[0]?.email).toBe("yuen@example.com");
    });

    // The ledger is what stops a nightly sweep minting a fresh Connect link every night for the
    // same person -- the failure mode a delayed send invites that an immediate one does not.
    it("stops offering one once it has been sent", () => {
      const service = labWith({
        id: "yuen",
        name: "Yuen Chen",
        email: "yuen@example.com",
        member_type: "alumni",
        receives_nudges: true,
      });
      service.recordOnboardingGuideSent({
        actor: "admin-1",
        template_id: "alumni",
        email: "yuen@example.com",
        sent: true,
      });
      const later = new Date(Date.now() + 20 * 24 * 60 * 60 * 1000).toISOString();
      expect(service.dueAlumniSlackInvites({ nowIso: later })).toHaveLength(1);

      service.markAlumniSlackInviteSent("yuen");
      expect(service.dueAlumniSlackInvites({ nowIso: later })).toEqual([]);
    });

    // Alumni are mailed at whichever address they still read, which is routinely not the one their
    // record is keyed by. Matching only on the primary would leave those invitations unsent.
    it("finds the member behind the address the welcome actually went to", () => {
      const service = labWith({
        id: "yuen",
        name: "Yuen Chen",
        email: "yuen@cs.toronto.edu",
        correspondence_email: "yuenc2@illinois.edu",
        member_type: "alumni",
        receives_nudges: true,
      });
      service.recordOnboardingGuideSent({
        actor: "admin-1",
        template_id: "alumni",
        email: "yuenc2@illinois.edu",
        sent: true,
      });
      const later = new Date(Date.now() + 20 * 24 * 60 * 60 * 1000).toISOString();
      expect(service.dueAlumniSlackInvites({ nowIso: later }).map((e) => e.member_id)).toEqual([
        "yuen",
      ]);
    });

    // A welcome that never left is not a welcome, so nothing follows it.
    it("ignores a welcome the send could not deliver", () => {
      const service = labWith({
        id: "yuen",
        name: "Yuen Chen",
        email: "yuen@example.com",
        member_type: "alumni",
        receives_nudges: true,
      });
      service.recordOnboardingGuideSent({
        actor: "admin-1",
        template_id: "alumni",
        email: "yuen@example.com",
        sent: false,
      });
      const later = new Date(Date.now() + 20 * 24 * 60 * 60 * 1000).toISOString();
      expect(service.dueAlumniSlackInvites({ nowIso: later })).toEqual([]);
    });

    // Ayush's report: "profile shows 100% but it keeps messaging about incompleteness". The 100% was
    // right. A notification is a point-in-time copy, and nothing used to take one back, so the copy
    // sent before the blanks were filled stayed unread forever -- lighting the bell, re-toasting on
    // every session, and eventually escalating to the professor about work already done.
    it("takes back a profile reminder once the member has closed the gap", async () => {
      const service = labWith({
        id: "ayush",
        name: "Ayush Nangia",
        slack_user_id: "U-AY",
        receives_nudges: true,
        member_type: "full",
        status: "active",
      });
      const outstanding = unwrap(
        await service.sendMemberNudge(
          {
            channel: "slack",
            recipient_member_ids: ["ayush"],
            message: "Your profile is missing required fields.",
            kind: "profile",
            title: "Your profile is missing required fields",
            important: true,
          },
          "cron",
        ),
      );
      expect(outstanding.created).toHaveLength(1);
      expect(
        unwrap(service.listMemberNotifications("ayush")).notifications[0]?.read_at,
      ).toBeUndefined();

      // Every mandatory field, and enough timeline for the second half of the rule.
      unwrap(
        service.updateOwnProfile("ayush", {
          arr_reviewer_qualified: false,
          calendar_email: "ayush@lab.test",
          location: "Toronto",
          research_topics: ["causality"],
          correspondence_email: "ayush@lab.test",
          whatsapp: "+1 555 0100",
          joined_month: "2026-01",
          affiliation: "University of Toronto",
          hours_per_week: 20,
          graduated_month: "2027-06",
          next_position: "Considering research positions",
          github_url: "https://github.com/ayush",
          linkedin_url: "https://linkedin.com/in/ayush",
          twitter_url: "https://x.com/ayush",
          personal_website: "https://example.test/ayush",
          linkedin_urn: "ACoAAB1234567",
          cv_url: "https://example.test/cv.pdf",
          one_on_one_folder_url: "https://drive.google.com/drive/folders/ayush",
          intake_form_url: "https://docs.google.com/forms/d/e/1FAIpQL/viewform",
          openreview_id: "~Ayush_Nangia1",
          trips: [{ city: "Toronto", start: "2026-09-01", end: "2026-09-05" }],
          milestones: [{ date: "2026-10-01", label: "Thesis draft" }],
        } as never),
      );

      // Two mechanisms now converge on this, and the member-visible contract is what both promise:
      // nothing is still chasing them. retractSettledProfileNudges marks the reminder read on the
      // save that closed the gap; clearResolvedProfileNotifications deletes the ones whose title is
      // on its allowlist when the list is next read. Either way the outstanding reminder is gone.
      const after = unwrap(service.listMemberNotifications("ayush")).notifications;
      expect(after.filter((entry) => entry.kind === "profile" && !entry.read_at)).toEqual([]);
    });

    // The half retractSettledProfileNudges adds on its own: a profile reminder whose title is not
    // on the delete allowlist is retracted rather than left outstanding forever. It stays in the
    // log -- the member keeps the record of what they were asked and when -- but reads as settled.
    it("retracts a profile reminder the title allowlist does not cover", async () => {
      const service = labWith({
        id: "ayush",
        name: "Ayush Nangia",
        slack_user_id: "U-AY",
        receives_nudges: true,
        member_type: "full",
        status: "active",
      });
      unwrap(
        await service.sendMemberNudge(
          {
            channel: "slack",
            recipient_member_ids: ["ayush"],
            message: "Two fields left on your profile.",
            kind: "profile",
            title: "Two fields left on your profile",
            important: true,
          },
          "cron",
        ),
      );

      unwrap(
        service.updateOwnProfile("ayush", {
          arr_reviewer_qualified: false,
          calendar_email: "ayush@lab.test",
          location: "Toronto",
          research_topics: ["causality"],
          correspondence_email: "ayush@lab.test",
          whatsapp: "+1 555 0100",
          joined_month: "2026-01",
          affiliation: "University of Toronto",
          hours_per_week: 20,
          graduated_month: "2027-06",
          next_position: "Considering research positions",
          github_url: "https://github.com/ayush",
          linkedin_url: "https://linkedin.com/in/ayush",
          twitter_url: "https://x.com/ayush",
          personal_website: "https://example.test/ayush",
          linkedin_urn: "ACoAAB1234567",
          cv_url: "https://example.test/cv.pdf",
          one_on_one_folder_url: "https://drive.google.com/drive/folders/ayush",
          intake_form_url: "https://docs.google.com/forms/d/e/1FAIpQL/viewform",
          openreview_id: "~Ayush_Nangia1",
          trips: [{ city: "Toronto", start: "2026-09-01", end: "2026-09-05" }],
          milestones: [{ date: "2026-10-01", label: "Thesis draft" }],
        } as never),
      );

      const after = unwrap(service.listMemberNotifications("ayush")).notifications;
      const reminder = after.find((entry) => entry.title === "Two fields left on your profile");
      expect(reminder).toBeDefined();
      expect(reminder?.read_at).toBeTruthy();
      // Read alone looks the same as "still owed" in the Earlier fold.
      expect(reminder?.resolved_at).toBeTruthy();
    });

    // The headshot reminder settles on different evidence, so filling in a blank field must not
    // mark it dealt with. It is why the two carry different kinds.
    it("leaves a photo reminder alone when the fields are filled in", async () => {
      const service = labWith({
        id: "ayush",
        name: "Ayush Nangia",
        slack_user_id: "U-AY",
        receives_nudges: true,
        member_type: "full",
        status: "active",
      });
      unwrap(
        await service.sendMemberNudge(
          {
            channel: "slack",
            recipient_member_ids: ["ayush"],
            message: "Your profile photo needs replacing.",
            kind: "profile_photo",
            title: "Your profile photo needs replacing",
          },
          "cron",
        ),
      );
      unwrap(service.updateOwnProfile("ayush", { location: "Toronto" } as never));
      const after = unwrap(service.listMemberNotifications("ayush")).notifications;
      expect(after[0]?.kind).toBe("profile_photo");
      expect(after[0]?.read_at).toBeUndefined();
    });

    // The bug this rule exists for. The professor is typed `full` on the sheet like everybody else
    // in the lab, so the member-type rule opted them in -- and the first Sunday pass afterwards
    // named every paper they coauthor, which for a PI is every paper in the lab, as a Slack DM and
    // a dashboard toast.
    it("silences the head professor even though the sheet types them full", () => {
      const service = new AdminBotService();
      unwrap(service.upsertLabMember({ id: "zhijing", name: "Zhijing Jin", member_type: "full" }));
      unwrap(service.upsertLabMember({ id: "mei", name: "Mei Chen", member_type: "full" }));
      unwrap(service.updateSettings({ head_professor_member_id: "zhijing" } as never));

      const result = unwrap(
        service.seedNudgeListFromMemberTypes({ actor: "admin-1", dryRun: false }),
      );
      expect(result.silenced).toEqual(["zhijing"]);
      expect(result.added).toEqual(["mei"]);
      // Stored as a decision, so a second run cannot read the absence as "nobody has chosen yet".
      const stored = unwrap(service.listLabMembers()).members;
      expect(stored.find((member) => member.id === "zhijing")?.receives_nudges).toBe(false);
    });

    // Belt and braces to the seeding rule above: the flag is a per-person choice an admin makes,
    // but "AdminBot does not chase the PI" is a property of the system, so a hand edit or a stale
    // import that ticks the box still cannot produce a message.
    it("refuses the head professor even when somebody has put them on the list", async () => {
      const service = labWith({
        id: "zhijing",
        name: "Zhijing Jin",
        slack_user_id: "U-ZJ",
        receives_nudges: true,
      });
      unwrap(service.updateSettings({ head_professor_member_id: "zhijing" } as never));

      const result = await nudge(service, "zhijing");
      expect(result.created).toEqual([]);
      expect(result.skipped).toEqual([
        { member_id: "zhijing", reason: "member is the head professor" },
      ]);
      // And no portal notification either: the toast is AdminBot addressing them just the same.
      expect(unwrap(service.listMemberNotifications("zhijing")).notifications).toEqual([]);
    });

    // Access is the union of somebody's levels, but alumni are off the list regardless of which
    // other levels they carry -- having left outranks having coauthored.
    it("silences an alumnus whatever else they are", () => {
      const service = new AdminBotService();
      unwrap(
        service.upsertLabMember({
          id: "both",
          name: "Both",
          member_type: "alumni, coauthor-major",
        }),
      );
      const result = unwrap(
        service.seedNudgeListFromMemberTypes({ actor: "admin-1", dryRun: false }),
      );
      expect(result.silenced).toEqual(["both"]);
    });

    // The rule predates the list and does not go through it: ticking somebody's box cannot start
    // messaging an alumnus, on Slack or anywhere else.
    it("refuses an alumnus even when somebody has put them on the list", async () => {
      const service = labWith({
        id: "gone",
        name: "Gone",
        slack_user_id: "U1",
        member_type: "alumni",
        receives_nudges: true,
      });
      const result = await nudge(service, "gone");
      expect(result.created).toEqual([]);
      expect(result.skipped).toEqual([{ member_id: "gone", reason: "member is alumni" }]);
    });

    // POST /nudges/send's admin_override: an admin naming an alumnus by hand reaches them, and the
    // skip they bypass is still in force for everybody else (the sweeps never pass the option).
    it("reaches an alumnus off the list only on an admin override", async () => {
      const service = labWith({
        id: "gone",
        name: "Gone",
        slack_user_id: "U1",
        member_type: "alumni",
        receives_nudges: false,
      });
      const send = (adminOverride?: boolean) =>
        service.sendMemberNudge(
          { channel: "slack", recipient_member_ids: ["gone"], message: "Ping." },
          "admin-1",
          adminOverride ? { allowAlumni: true, ignoreNudgeList: true } : {},
        );
      expect(unwrap(await send()).skipped).toEqual([
        { member_id: "gone", reason: "member is alumni" },
      ]);
      const overridden = unwrap(await send(true));
      expect(overridden.skipped).toEqual([]);
      expect(overridden.created).toHaveLength(1);
    });

    it("keeps the head professor and an optional stop under an admin override", async () => {
      const service = labWith({
        id: "zhijing",
        name: "Zhijing Jin",
        slack_user_id: "U-ZJ",
        receives_nudges: true,
      });
      unwrap(service.updateSettings({ head_professor_member_id: "zhijing" } as never));
      const result = unwrap(
        await service.sendMemberNudge(
          { channel: "slack", recipient_member_ids: ["zhijing"], message: "Ping." },
          "admin-1",
          { allowAlumni: true, ignoreNudgeList: true },
        ),
      );
      expect(result.skipped).toEqual([
        { member_id: "zhijing", reason: "member is the head professor" },
      ]);

      const stopped = labWith({
        id: "quiet",
        name: "Quiet",
        slack_user_id: "U2",
        member_type: "alumni",
        slack_stop_at: "2026-01-01T00:00:00.000Z",
      });
      const optional = unwrap(
        await stopped.sendMemberNudge(
          { channel: "slack", recipient_member_ids: ["quiet"], message: "Ping.", optional: true },
          "admin-1",
          { allowAlumni: true, ignoreNudgeList: true },
        ),
      );
      expect(optional.skipped).toEqual([{ member_id: "quiet", reason: "member replied stop" }]);
    });

    // The roster records having left in two fields and the imported rows use `member_type`. A
    // check that reads only `status` sees none of the 22 alumni who carry the type alone.
    it("refuses an alumnus recorded by status too", async () => {
      const service = labWith({
        id: "gone",
        name: "Gone",
        slack_user_id: "U1",
        status: "alumni",
        receives_nudges: true,
      });
      expect((await nudge(service, "gone")).created).toEqual([]);
    });

    // 94 of the 200 roster rows carry no member type. Reading that gap as "no access" would turn a
    // hole in the spreadsheet into a decision about a person; they stay silent by default instead,
    // which is the same outcome without the false record of a choice nobody made.
    it("leaves a row the sheet cannot answer for undecided", () => {
      const service = new AdminBotService();
      unwrap(service.upsertLabMember({ id: "blank", name: "Blank Row" }));
      const result = unwrap(
        service.seedNudgeListFromMemberTypes({ actor: "admin-1", dryRun: false }),
      );
      expect(result.silenced).toEqual([]);
      expect(result.added).toEqual([]);
      expect(result.undecided).toBe(1);
      expect(unwrap(service.listLabMembers()).members[0]?.receives_nudges).toBeUndefined();
    });

    // The people the lab chases: its own members, plus the two external levels doing enough of the
    // work that the reminders are about them too. Everyone else is left out or written off.
    it("seeds the three nudgeable levels and nobody else", () => {
      const service = new AdminBotService();
      unwrap(service.upsertLabMember({ id: "mei", name: "Mei Chen", member_type: "full" }));
      unwrap(
        service.upsertLabMember({
          id: "kai",
          name: "Kai Ito",
          member_type: "full, coauthor-major",
        }),
      );
      unwrap(
        service.upsertLabMember({ id: "major", name: "Major", member_type: "coauthor-major" }),
      );
      unwrap(
        service.upsertLabMember({
          id: "advisee",
          name: "Advisee",
          member_type: "own-pace-advisee",
        }),
      );
      unwrap(
        service.upsertLabMember({ id: "minor", name: "Minor", member_type: "coauthor-minor" }),
      );
      unwrap(service.upsertLabMember({ id: "blank", name: "Blank Row" }));
      unwrap(
        service.upsertLabMember({
          id: "gone",
          name: "Gone",
          member_type: "full",
          status: "alumni",
        }),
      );
      const result = unwrap(
        service.seedNudgeListFromMemberTypes({ actor: "admin-1", dryRun: false }),
      );
      expect(result.added.toSorted()).toEqual(["advisee", "kai", "major", "mei"]);
      expect(result.silenced.toSorted()).toEqual(["gone", "minor"]);
      expect(service.listAuditEvents().map((event) => event.type)).toContain("nudge_list.seeded");
    });

    // The Member Type column is blank for 94 of the 200 roster rows, one of whom is an active
    // author holding a paper's venue cycle. A test-onboard batch is the lab saying "we are
    // onboarding this person", which answers the question that column left open.
    it("seeds somebody the lab is onboarding even with no member type", () => {
      const service = new AdminBotService();
      unwrap(service.upsertLabMember({ id: "khai", name: "Khai", test_onboard_batch: 2 }));
      expect(
        unwrap(service.seedNudgeListFromMemberTypes({ actor: "admin-1", dryRun: false })).added,
      ).toEqual(["khai"]);
    });

    // A batch does not outrank having left, or an access level with no portal to act in. Four of
    // the twenty-one batched people on the live roster are alumni.
    it("does not let a batch override an exclusion", () => {
      const service = new AdminBotService();
      unwrap(
        service.upsertLabMember({
          id: "gone",
          name: "Gone",
          member_type: "alumni",
          test_onboard_batch: 3,
        }),
      );
      unwrap(
        service.upsertLabMember({
          id: "guest",
          name: "Guest",
          member_type: "acquaintance",
          test_onboard_batch: 1,
        }),
      );
      const result = unwrap(
        service.seedNudgeListFromMemberTypes({ actor: "admin-1", dryRun: false }),
      );
      expect(result.added).toEqual([]);
      expect(result.silenced.toSorted()).toEqual(["gone", "guest"]);
    });

    it("reports without writing when it is only asked to simulate", () => {
      const service = new AdminBotService();
      unwrap(service.upsertLabMember({ id: "mei", name: "Mei Chen", member_type: "full" }));
      expect(
        unwrap(service.seedNudgeListFromMemberTypes({ actor: "admin-1", dryRun: true })).added,
      ).toEqual(["mei"]);
      expect(
        unwrap(service.listLabMembers()).members.find((member) => member.id === "mei")
          ?.receives_nudges,
      ).toBeUndefined();
    });

    // Safe to run twice: it fills in the absence of a decision and never overrides one, so an
    // admin who took somebody off the list does not get them back on the next run.
    it("leaves a decision already made alone", () => {
      const service = new AdminBotService();
      unwrap(
        service.upsertLabMember({
          id: "removed",
          name: "Removed",
          member_type: "full",
          receives_nudges: false,
        }),
      );
      const result = unwrap(
        service.seedNudgeListFromMemberTypes({ actor: "admin-1", dryRun: false }),
      );
      expect(result.added).toEqual([]);
      expect(result.already_decided).toBe(1);
    });

    it("refuses to let a member add themselves", () => {
      const service = labWith({ id: "guest", name: "Guest", slack_user_id: "U1" });
      const result = service.updateOwnProfile("guest", { receives_nudges: true });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.message).toBe(
          "receives_nudges cannot be changed from a self profile update",
        );
      }
    });
  });

  it("sends a member nudge over email, requiring a subject and skipping members without an email", async () => {
    const executor = { execute: vi.fn(async () => ({ handled: true })) };
    const service = new AdminBotService(undefined, { executor });
    unwrap(
      service.upsertLabMember({
        receives_nudges: true,
        id: "e1",
        name: "Has Email",
        email: "e1@example.test",
      }),
    );
    unwrap(service.upsertLabMember({ receives_nudges: true, id: "e2", name: "No Email" }));

    const missingSubject = await service.sendMemberNudge(
      { channel: "email", recipient_member_ids: ["e1"], message: "hi" },
      "admin-1",
    );
    expect(missingSubject).toMatchObject({ ok: false, status: 400 });

    const result = unwrap(
      await service.sendMemberNudge(
        {
          channel: "email",
          recipient_member_ids: ["e1", "e2"],
          message: "Announcement: lab meeting moved to Friday.",
          subject: "Schedule change",
        },
        "admin-1",
      ),
    );

    expect(result.created).toHaveLength(1);
    expect(result.created[0]).toMatchObject({
      type: "member_nudge.send",
      status: "executed",
      proposed_payload: {
        channel: "email",
        to: "e1@example.test",
        subject: "Schedule change",
        body: "Announcement: lab meeting moved to Friday.\n\nOpen AdminBot: https://admin.safe.eu\n\n-- AdminBot",
        body_html: expect.stringContaining("<p>Announcement: lab meeting moved to Friday.</p>"),
      },
    });
    expect(result.skipped).toEqual([
      { member_id: "e2", reason: "member has no correspondence or account email" },
    ]);
  });

  it("writes to the correspondence address, and reaches a member who has only that one", async () => {
    // `email` is the departmental identity the account is keyed by. It is not necessarily a mailbox
    // anybody reads, and the roster says so: the correspondence address is the one the lab writes
    // to for outreach, and several members have no departmental address at all.
    const executor = { execute: vi.fn(async () => ({ handled: true })) };
    const service = new AdminBotService(undefined, { executor });
    unwrap(
      service.upsertLabMember({
        receives_nudges: true,
        id: "c1",
        name: "Reads Elsewhere",
        email: "c1@cs.toronto.edu",
        correspondence_email: "elsewhere@example.test",
      }),
    );
    unwrap(
      service.upsertLabMember({
        receives_nudges: true,
        id: "c2",
        name: "No Departmental Mailbox",
        correspondence_email: "only@example.test",
      }),
    );

    const result = unwrap(
      await service.sendMemberNudge(
        {
          channel: "email",
          recipient_member_ids: ["c1", "c2"],
          message: "Add the Overleaf link to your ICLR paper.",
          subject: "Overleaf link",
        },
        "admin-1",
      ),
    );

    expect(result.skipped).toEqual([]);
    expect(
      result.created.map((proposal) => (proposal.proposed_payload as { to?: string }).to),
    ).toEqual(["elsewhere@example.test", "only@example.test"]);
    // The approval card and the audit row name the same address the send used.
    expect(result.created[0]?.target).toMatchObject({ target: "elsewhere@example.test" });
  });

  it("skips a recipient whose send actually fails at execution, without failing the rest of the batch", async () => {
    const service = new AdminBotService(undefined, {
      executor: { execute: vi.fn(async () => ({ handled: false })) },
    });
    unwrap(
      service.upsertLabMember({
        receives_nudges: true,
        id: "with-slack",
        name: "With Slack",
        slack_user_id: "U1",
      }),
    );

    const result = unwrap(
      await service.sendMemberNudge(
        { channel: "slack", recipient_member_ids: ["with-slack"], message: "hi" },
        "admin-1",
      ),
    );

    expect(result.created).toEqual([]);
    expect(result.skipped).toEqual([
      {
        member_id: "with-slack",
        reason: "no live connector handles action type member_nudge.send",
      },
    ]);
  });

  // Regression guard for the approval model. Each of these once passed silently while the policy
  // table was ignored: approvalPolicy() dropped its arguments, resolvePolicy() returned a fresh
  // single-admin policy, listPending() rewrote stored requirements, and approve()/execute()
  // compared against hardcoded literals instead of the requirement.
  describe("approval policy enforcement", () => {
    it("carries each action's declared roles and quorum onto the proposal", () => {
      const service = new AdminBotService();
      const publicPost = unwrap(
        service.createProposal({ type: "social_media.post_publicly", summary: "Announce" }),
      );
      const auto = unwrap(
        service.createProposal({ type: "member_nudge.send", summary: "Nudge the roster" }),
      );

      expect(publicPost.approval_requirement).toEqual({
        requires_approval: true,
        approver_roles: ["admin"],
        min_approvals: 2,
      });
      expect(publicPost.status).toBe("pending");
      expect(auto.approval_requirement.requires_approval).toBe(false);
      expect(auto.status).toBe("approved");
    });

    it("does not let one person satisfy a two-person quorum", async () => {
      const service = new AdminBotService();
      const proposal = unwrap(
        service.createProposal({ type: "paper_publish.submit", summary: "Submit to NeurIPS" }),
      );
      expect(proposal.approval_requirement.min_approvals).toBe(2);

      // Same member, different role label and note: still one approver.
      unwrap(
        service.approve(proposal.id, {
          payload_hash: proposal.payload_hash,
          approver_role: "admin",
          approver_id: "andrew",
          note: "first",
        }),
      );
      unwrap(
        service.approve(proposal.id, {
          payload_hash: proposal.payload_hash,
          approver_role: "admin",
          approver_id: "andrew",
          note: "second",
        }),
      );

      expect(service.getProposal(proposal.id)?.status).toBe("pending");
      expect(await service.execute(proposal.id, { dry_run: true })).toMatchObject({
        ok: false,
        status: 409,
      });

      unwrap(
        service.approve(proposal.id, {
          payload_hash: proposal.payload_hash,
          approver_role: "admin",
          approver_id: "zhijing",
        }),
      );
      expect(service.getProposal(proposal.id)?.status).toBe("approved");
      expect(await service.execute(proposal.id, { dry_run: true })).toMatchObject({ ok: true });
    });

    it("rejects an approver whose role is outside the action's allowed roles", () => {
      const service = new AdminBotService();
      const proposal = unwrap(
        service.createProposal({ type: "paper_publish.submit", summary: "Submit to NeurIPS" }),
      );

      // Every approval-gated action is admin-only, so a plain member is always outside the set.
      expect(proposal.approval_requirement.approver_roles).toEqual(["admin"]);
      expect(
        service.approve(proposal.id, {
          payload_hash: proposal.payload_hash,
          approver_role: "member",
          approver_id: "manager-1",
        }),
      ).toMatchObject({ ok: false, status: 403 });
    });

    it("leaves stored approval requirements untouched when listing pending proposals", () => {
      const service = new AdminBotService();
      const proposal = unwrap(
        service.createProposal({ type: "paper_publish.submit", summary: "Submit to NeurIPS" }),
      );

      unwrap(service.listPending());
      unwrap(service.listPending());

      expect(service.getProposal(proposal.id)?.approval_requirement).toEqual({
        requires_approval: true,
        approver_roles: ["admin"],
        min_approvals: 2,
      });
    });
  });

  it("rejects an empty message or an empty recipient list", async () => {
    const service = new AdminBotService();
    expect(
      await service.sendMemberNudge(
        { channel: "slack", recipient_member_ids: ["a"], message: "   " },
        "admin-1",
      ),
    ).toMatchObject({ ok: false, status: 400 });
    expect(
      await service.sendMemberNudge(
        { channel: "slack", recipient_member_ids: [], message: "hi" },
        "admin-1",
      ),
    ).toMatchObject({ ok: false, status: 400 });
  });

  // Onboarding was generated once at first upsert and never updated by any code path, so every
  // checklist stayed permanently unfinished and could not drive a reminder.
  describe("onboarding step tracking", () => {
    function seed(service: AdminBotService, id: string, extra: Record<string, unknown> = {}) {
      return unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id,
          name: id,
          slack_user_id: `U-${id}`,
          ...extra,
        }),
      );
    }

    it("starts every member with the LinkedIn step outstanding", () => {
      const service = new AdminBotService();
      const member = seed(service, "sam");
      expect(member.onboarding?.steps.find((step) => step.id === "linkedin")?.status).not.toBe(
        "complete",
      );
    });

    it("marks a step complete and promotes the next required one", () => {
      const service = new AdminBotService();
      seed(service, "sam");
      const updated = unwrap(service.setOnboardingStep("sam", "linkedin", true, "sam"));

      const steps = updated.onboarding?.steps ?? [];
      expect(steps.find((step) => step.id === "linkedin")?.status).toBe("complete");
      // `current` is positional — the first required step still outstanding, which is the shared
      // Drive folder note.
      expect(steps.find((step) => step.status === "current")?.id).toBe("drive_folder");
    });

    it("can un-complete a step, pulling current back to it", () => {
      const service = new AdminBotService();
      seed(service, "sam");
      unwrap(service.setOnboardingStep("sam", "drive_folder", true, "sam"));
      const reverted = unwrap(service.setOnboardingStep("sam", "drive_folder", false, "admin"));
      expect(reverted.onboarding?.steps.find((step) => step.status === "current")?.id).toBe(
        "drive_folder",
      );
    });

    it("rejects an unknown step and an unknown member", () => {
      const service = new AdminBotService();
      seed(service, "sam");
      expect(service.setOnboardingStep("sam", "myspace", true, "sam")).toMatchObject({
        ok: false,
        status: 400,
      });
      expect(service.setOnboardingStep("ghost", "linkedin", true, "admin")).toMatchObject({
        ok: false,
        status: 404,
      });
    });

    it("does not reset a member's progress when their profile is edited", () => {
      const service = new AdminBotService();
      seed(service, "sam");
      unwrap(service.setOnboardingStep("sam", "linkedin", true, "sam"));
      const edited = unwrap(
        service.upsertLabMember({ receives_nudges: true, id: "sam", name: "Sam Student" }),
      );
      expect(edited.onboarding?.steps.find((step) => step.id === "linkedin")?.status).toBe(
        "complete",
      );
    });

    it("lists only current members who still owe the step", () => {
      const service = new AdminBotService();
      seed(service, "sam");
      seed(service, "joined");
      seed(service, "gone", { status: "alumni" });
      seed(service, "outsider", { status: "external" });
      unwrap(service.setOnboardingStep("joined", "linkedin", true, "joined"));

      const pending = unwrap(service.listOnboardingStepPending("linkedin"));
      expect(pending.members.map((member) => member.id)).toEqual(["sam"]);
      expect(service.listOnboardingStepPending("myspace")).toMatchObject({
        ok: false,
        status: 400,
      });
    });

    it("carries the composed nudge message so external tooling reuses the exact wording", () => {
      const service = new AdminBotService();
      const pending = unwrap(service.listOnboardingStepPending("linkedin"));
      // Bullets are {text, points} objects; interpolating the object itself printed
      // "[object Object]" into real DMs.
      expect(pending.message).not.toContain("[object Object]");
      expect(pending.message).toContain("Connect on LinkedIn");
      // The reaction line is what scripts/adminbot_onboarding_confirm.py acts on.
      expect(pending.message).toContain("React to this message with ✅");
    });
  });

  describe("onboarding step nudge", () => {
    it("nudges each outstanding member once, with the step's own links", async () => {
      const executor = { execute: vi.fn(async () => ({ handled: true })) };
      const service = new AdminBotService(undefined, { executor });
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "sam",
          name: "Sam",
          slack_user_id: "U1",
        }),
      );
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "kai",
          name: "Kai",
          slack_user_id: "U2",
        }),
      );
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "done",
          name: "Done",
          slack_user_id: "U3",
        }),
      );
      unwrap(service.setOnboardingStep("done", "linkedin", true, "done"));

      const result = unwrap(
        await service.nudgeOnboardingStep({ step_id: "linkedin", channel: "slack" }, "admin-1"),
      );

      expect(result.created).toHaveLength(2);
      expect(result.created.every((proposal) => proposal.type === "member_nudge.send")).toBe(true);
      // The message is derived from the checklist definition, so it cannot drift from the
      // welcome screen's wording or links.
      const payload = JSON.stringify(result.created[0]?.proposed_payload);
      expect(payload).toContain("https://www.linkedin.com/company/jinesis-lab/");
      expect(payload).toContain("Connect on LinkedIn");
    });

    it("sends nothing when everyone has already done the step", async () => {
      const executor = { execute: vi.fn(async () => ({ handled: true })) };
      const service = new AdminBotService(undefined, { executor });
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "sam",
          name: "Sam",
          slack_user_id: "U1",
        }),
      );
      unwrap(service.setOnboardingStep("sam", "linkedin", true, "sam"));

      expect(
        unwrap(await service.nudgeOnboardingStep({ step_id: "linkedin", channel: "slack" }, "a")),
      ).toEqual({ created: [], skipped: [] });
    });

    it("skips members with no route on the chosen channel instead of failing the batch", async () => {
      const executor = { execute: vi.fn(async () => ({ handled: true })) };
      const service = new AdminBotService(undefined, { executor });
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "sam",
          name: "Sam",
          slack_user_id: "U1",
        }),
      );
      unwrap(service.upsertLabMember({ receives_nudges: true, id: "noslack", name: "No Slack" }));

      const result = unwrap(
        await service.nudgeOnboardingStep({ step_id: "linkedin", channel: "slack" }, "admin-1"),
      );
      expect(result.created).toHaveLength(1);
      expect(result.skipped.map((skip) => skip.member_id)).toEqual(["noslack"]);
    });

    it("carries a subject on the email channel and honours an override message", async () => {
      const executor = { execute: vi.fn(async () => ({ handled: true })) };
      const service = new AdminBotService(undefined, { executor });
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "sam",
          name: "Sam",
          email: "sam@example.com",
        }),
      );

      const result = unwrap(
        await service.nudgeOnboardingStep(
          { step_id: "linkedin", channel: "email", message: "Please join the org." },
          "admin-1",
        ),
      );
      const payload = JSON.stringify(result.created[0]?.proposed_payload);
      expect(payload).toContain("Please join the org.");
      expect(payload).toContain("Reminder: Connect on LinkedIn");
    });
  });

  describe("migrateMemberNotesToFields", () => {
    it("moves a notes line into the field that owns it, and keeps the rest of the prose", () => {
      const service = new AdminBotService();
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "m1",
          name: "Ada",
          notes: "Joined month: 2026-03\nWhatsApp: +1 555 0100\nPrefers async check-ins.",
        }),
      );

      const result = unwrap(service.migrateMemberNotesToFields("admin"));
      expect(result.fieldsFilled).toBe(2);
      expect(result.membersUpdated).toBe(1);

      const member = unwrap(service.listLabMembers()).members[0]!;
      expect(member.joined_month).toBe("2026-03");
      expect(member.whatsapp).toBe("+1 555 0100");
      // Unrecognised prose is not a schema field and must survive untouched.
      expect(member.notes).toBe("Prefers async check-ins.");
    });

    it("never overwrites a field that already holds a value", () => {
      const service = new AdminBotService();
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "m1",
          name: "Ada",
          location: "Toronto",
          notes: "Location: Somewhere stale",
        }),
      );

      const result = unwrap(service.migrateMemberNotesToFields("admin"));

      // The stored field wins; the line was a duplicate of a fact already held properly.
      expect(unwrap(service.listLabMembers()).members[0]?.location).toBe("Toronto");
      expect(result.fieldsFilled).toBe(0);
      // It is still removed, because leaving it keeps the two-sources-of-truth problem alive.
      expect(unwrap(service.listLabMembers()).members[0]?.notes).toBeUndefined();
    });

    it("splits research interests into the list the roster stores", () => {
      const service = new AdminBotService();
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "m1",
          name: "Ada",
          notes: "Research interests: reasoning, alignment",
        }),
      );

      unwrap(service.migrateMemberNotesToFields("admin"));

      expect(unwrap(service.listLabMembers()).members[0]?.research_topics).toEqual([
        "reasoning",
        "alignment",
      ]);
    });

    it("is a no-op on a second run", () => {
      const service = new AdminBotService();
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "m1",
          name: "Ada",
          notes: "Joined month: 2026-03",
        }),
      );

      unwrap(service.migrateMemberNotesToFields("admin"));
      const second = unwrap(service.migrateMemberNotesToFields("admin"));

      // A partial run must be safe to repeat, so re-running changes nothing.
      expect(second.membersUpdated).toBe(0);
      expect(second.fieldsFilled).toBe(0);
      expect(unwrap(service.listLabMembers()).members[0]?.joined_month).toBe("2026-03");
    });

    it("leaves a member with only free-text notes completely alone", () => {
      const service = new AdminBotService();
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "m1",
          name: "Ada",
          notes: "Just a note.",
        }),
      );

      const result = unwrap(service.migrateMemberNotesToFields("admin"));

      expect(result.membersUpdated).toBe(0);
      expect(unwrap(service.listLabMembers()).members[0]?.notes).toBe("Just a note.");
    });
  });

  // upsertLabMember merges its input over the stored record, so callers legitimately send only the
  // fields they are changing. Validating the raw patch instead of the merge meant a partial update
  // read as "a member with no name" -- and because the HTTP layer casts the JSON body straight to
  // the input type, the missing name reached validateLabMember as undefined and threw a TypeError
  // out of the route as a 500. That is the whole "add a commitment button does nothing" bug: the
  // Control UI's schedule editor sends availability/time_off/milestones and never a name, and an
  // admin session routes those through this method rather than through updateOwnProfile.
  // Whether a member counts as active in Slack. The sweep counts messages; the badge reads the
  // count. Both go through adminBotSlackActivityOf so they cannot disagree.
  // Deleting the key rather than blanking it: an empty string is indistinguishable from a member
  // who wrote nothing, which would quietly tell every reader that this person has nothing to
  // declare -- itself a disclosure.
  describe("confidential member fields", () => {
    const ada = { id: "ada", name: "Ada", personal_circumstances: "on dialysis Tuesdays" };

    it("keeps the field for the member themselves and for an admin", () => {
      expect(redactConfidentialMemberFields(ada, { memberId: "ada", isAdmin: false })).toEqual(ada);
      expect(redactConfidentialMemberFields(ada, { memberId: "bob", isAdmin: true })).toEqual(ada);
    });

    it("removes the key entirely for anyone else", () => {
      const seen = redactConfidentialMemberFields(ada, { memberId: "bob", isAdmin: false });
      expect("personal_circumstances" in seen).toBe(false);
      expect(seen.name).toBe("Ada");
      // The original is untouched -- this is a boundary rule, not storage.
      expect(ada.personal_circumstances).toBe("on dialysis Tuesdays");
    });

    it("removes it for a caller with no member identity at all", () => {
      expect(
        "personal_circumstances" in redactConfidentialMemberFields(ada, { isAdmin: false }),
      ).toBe(false);
    });
    it("hides where a member's 1:1 notes live from the rest of the lab", () => {
      const withFolder = {
        ...ada,
        one_on_one_folder_url: "https://drive.google.com/drive/folders/1AbCdEf",
      };
      expect(
        "one_on_one_folder_url" in
          redactConfidentialMemberFields(withFolder, { memberId: "bob", isAdmin: false }),
      ).toBe(false);
      expect(
        redactConfidentialMemberFields(withFolder, { memberId: "ada", isAdmin: false })
          .one_on_one_folder_url,
      ).toBe("https://drive.google.com/drive/folders/1AbCdEf");
    });
  });

  // A country has been lab-visible since login geolocation shipped; a city is a much finer
  // disclosure and is held to the same audience as the schedule fields.
  describe("inferred login location", () => {
    const ada = {
      id: "ada",
      name: "Ada",
      last_login_country: "Switzerland",
      last_login_city: "Zurich",
      last_login_timezone: "Europe/Zurich",
    };

    it("keeps the city for the member themselves and for an admin", () => {
      expect(
        redactConfidentialMemberFields(ada, {
          memberId: "ada",
          isAdmin: false,
          isMemberSession: true,
        }),
      ).toEqual(ada);
      expect(
        redactConfidentialMemberFields(ada, {
          memberId: "bob",
          isAdmin: true,
          isMemberSession: true,
        }),
      ).toEqual(ada);
    });

    it("hides the city from another member, but keeps the country they always saw", () => {
      const seen = redactConfidentialMemberFields(ada, {
        memberId: "bob",
        isAdmin: false,
        isMemberSession: true,
      });
      expect("last_login_city" in seen).toBe(false);
      expect("last_login_timezone" in seen).toBe(false);
      expect(seen.last_login_country).toBe("Switzerland");
    });
  });

  describe("slack activity", () => {
    it("classifies from the stored count against the shared threshold", () => {
      const base = { slack_user_id: "U1", slack_activity_checked_at: "2026-08-11T00:00:00.000Z" };
      expect(adminBotSlackActivityOf({ ...base, slack_messages_7d: 2 })).toBe("active");
      expect(adminBotSlackActivityOf({ ...base, slack_messages_7d: 9 })).toBe("active");
      expect(adminBotSlackActivityOf({ ...base, slack_messages_7d: 1 })).toBe("inactive");
      expect(adminBotSlackActivityOf({ ...base, slack_messages_7d: 0 })).toBe("inactive");
    });

    // Missing data is not silence. A member the sweep has never measured, or one with no Slack
    // account linked, must not read as inactive -- that would be an accusation from a gap.
    it("reads as unknown when nothing has been measured", () => {
      expect(adminBotSlackActivityOf({})).toBe("unknown");
      expect(adminBotSlackActivityOf({ slack_user_id: "U1" })).toBe("unknown");
      expect(
        adminBotSlackActivityOf({ slack_messages_7d: 5, slack_activity_checked_at: "2026-08-11" }),
      ).toBe("unknown");
      expect(
        adminBotSlackActivityOf({ slack_user_id: "U1", slack_activity_checked_at: "2026-08-11" }),
      ).toBe("unknown");
    });

    it("stamps counts onto the linked members it measured", async () => {
      const service = new AdminBotService();
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "chatty",
          name: "Chatty",
          slack_user_id: "U1",
        }),
      );
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "quiet",
          name: "Quiet",
          slack_user_id: "U2",
        }),
      );
      unwrap(service.upsertLabMember({ receives_nudges: true, id: "unlinked", name: "Unlinked" }));

      const result = unwrap(
        await service.refreshMemberDirectoryFromSlack(
          {
            fetchSlackMessageCounts: async () =>
              new Map([
                ["U1", 6],
                ["U2", 0],
              ]),
          },
          "cron",
        ),
      );
      expect(result.activityChecked).toBe(2);
      const members = unwrap(service.listLabMembers()).members;
      const byId = (id: string) => members.find((member) => member.id === id)!;
      expect(byId("chatty").slack_messages_7d).toBe(6);
      expect(adminBotSlackActivityOf(byId("chatty"))).toBe("active");
      // A measured zero is a real reading, so this member is inactive rather than unknown.
      expect(byId("quiet").slack_messages_7d).toBe(0);
      expect(adminBotSlackActivityOf(byId("quiet"))).toBe("inactive");
      // Never linked to Slack, so never measured.
      expect(byId("unlinked").slack_activity_checked_at).toBeUndefined();
    });

    // A failed sweep returns no keys at all. Overwriting every member with zero would mark the
    // whole lab inactive on one bad night.
    it("leaves the previous reading alone for a member it could not measure", async () => {
      const service = new AdminBotService();
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "chatty",
          name: "Chatty",
          slack_user_id: "U1",
        }),
      );
      unwrap(
        await service.refreshMemberDirectoryFromSlack(
          { fetchSlackMessageCounts: async () => new Map([["U1", 5]]) },
          "cron",
        ),
      );
      const result = unwrap(
        await service.refreshMemberDirectoryFromSlack(
          { fetchSlackMessageCounts: async () => new Map() },
          "cron",
        ),
      );
      expect(result.activityChecked).toBe(0);
      expect(
        unwrap(service.listLabMembers()).members.find((member) => member.id === "chatty")
          ?.slack_messages_7d,
      ).toBe(5);
    });
  });

  describe("partial updates", () => {
    function seeded() {
      const service = new AdminBotService();
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "ada",
          name: "Ada Lovelace",
          privilege_level: "admin",
          location: "Toronto",
        }),
      );
      return service;
    }

    it("accepts a schedule patch that carries no name, keeping the stored one", () => {
      const service = seeded();
      const saved = unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "ada",
          availability: [
            { start: "2026-04-01", end: "2026-04-30", hours_per_week: 10, project: "Writing" },
          ],
        } as never),
      );
      expect(saved.name).toBe("Ada Lovelace");
      expect(saved.location).toBe("Toronto");
      expect(saved.availability).toHaveLength(1);
    });

    it("accepts a time-off patch that carries no name", () => {
      const service = seeded();
      const saved = unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "ada",
          time_off: [
            { start: "2026-12-24", end: "2027-01-02", kind: "vacation", availability: "none" },
          ],
        } as never),
      );
      expect(saved.name).toBe("Ada Lovelace");
      expect(saved.time_off).toHaveLength(1);
    });

    // A genuinely nameless *new* member is still refused -- but as a 400 the caller can read,
    // never as a thrown TypeError.
    it("refuses a new member with no name, without throwing", () => {
      const service = new AdminBotService();
      const result = service.upsertLabMember({
        receives_nudges: true,
        id: "ghost",
        availability: [],
      } as never);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.status).toBe(400);
        expect(result.error.message).toBe("member name is required");
      }
    });

    it("still refuses a patch that blanks the name outright", () => {
      const service = seeded();
      const result = service.upsertLabMember({
        receives_nudges: true,
        id: "ada",
        name: "   ",
      } as never);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.message).toBe("member name is required");
      }
    });
  });

  describe("mandatory profile fields", () => {
    it("accepts an unavailable intake response but reports missing required social links", () => {
      const service = new AdminBotService();
      unwrap(
        service.upsertLabMember(
          completeMember({
            id: "intake",
            privilege_level: "member",
            intake_form_url: "",
            intake_form_unavailable: true,
          }),
        ),
      );
      expect(unwrap(service.listMembersWithIncompleteMandatoryFields()).members).toEqual([]);
      unwrap(
        service.upsertLabMember({
          id: "intake",
          intake_form_unavailable: false,
          twitter_url: "",
          personal_website: "",
        }),
      );
      expect(
        unwrap(service.listMembersWithIncompleteMandatoryFields()).members[0]?.missing_fields,
      ).toEqual(expect.arrayContaining(["intake_form_url", "twitter_url", "personal_website"]));
    });

    it("lists current members missing a required field, and skips alumni/external", () => {
      const service = new AdminBotService();
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "blank",
          name: "Blank",
          privilege_level: "member",
          // Nothing else set -- every mandatory field is missing.
        }),
      );
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "full",
          name: "Full",
          privilege_level: "member",
          arr_reviewer_qualified: false,
          calendar_email: "full@gmail.com",
          location: "Toronto",
          research_topics: ["nlp"],
          correspondence_email: "full@cs.toronto.edu",
          whatsapp: "(+1) 555 0100",
          joined_month: "2026-03",
          affiliation: "University of Toronto",
          hours_per_week: 20,
          graduated_month: "2027-06",
          next_position: "Considering research positions",
          github_url: "https://github.com/full",
          twitter_url: "https://x.com/full",
          personal_website: "https://example.com/full",
          linkedin_url: "https://www.linkedin.com/in/full",
          twitter_url: "https://x.com/full",
          personal_website: "https://example.com/full",
          linkedin_urn: "ACoAAB1234567",
          cv_url: "https://example.com/cv.pdf",
          one_on_one_folder_url: "https://drive.google.com/drive/folders/full",
          intake_form_url: "https://docs.google.com/forms/d/e/full/viewform",
          openreview_id: "~Full_Member1",
        }),
      );
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "gone",
          name: "Gone",
          status: "alumni",
        }),
      );

      const result = unwrap(service.listMembersWithIncompleteMandatoryFields());
      expect(result.members.map((member) => member.id)).toEqual(["blank"]);
      expect(result.members[0]?.missing_fields).toEqual(
        expect.arrayContaining([
          "calendar_email",
          "location",
          "research_topics",
          "correspondence_email",
          "whatsapp",
          "github_url",
          "linkedin_url",
          "cv_url",
          "openreview_id",
        ]),
      );
    });

    // The reminder and the profile page's required marks are one list now. Chasing a field the
    // page calls optional is the bug this pins shut; `name` and the admin-owned fields are the
    // documented exceptions -- validateLabMember refuses a nameless member outright, and the page
    // renders an admin-owned control disabled.
    it("chases exactly the fields the page marks required and lets a member fill in", () => {
      const service = new AdminBotService();
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "blank",
          name: "Blank",
          privilege_level: "member",
        }),
      );
      const missing = unwrap(service.listMembersWithIncompleteMandatoryFields()).members[0]
        ?.missing_fields;
      expect(missing).toEqual(
        adminBotMemberAnswerableProfileFields.filter((field) => field !== "arr_review_capacity"),
      );
      // Capacity only becomes required after the member confirms qualification.
      unwrap(service.upsertLabMember({ id: "blank", arr_reviewer_qualified: true }));
      expect(
        unwrap(service.listMembersWithIncompleteMandatoryFields()).members[0]?.missing_fields,
      ).toEqual(
        adminBotMemberAnswerableProfileFields.filter((field) => field !== "arr_reviewer_qualified"),
      );
    });

    // The rule that used to exempt `linkedin_urn`: a field the member's own page will not let them
    // answer must not be chased, or they get a message every three days they can do nothing about.
    // adminBotAdminOwnedProfileFields is empty now, so this asserts the rule over an empty set --
    // kept because the rule is what makes that list safe to repopulate.
    it("leaves alone a member whose only blank is one the lab owes", () => {
      const service = new AdminBotService();
      unwrap(service.upsertLabMember(completeMember({ id: "done", privilege_level: "member" })));
      for (const field of adminBotAdminOwnedProfileFields) {
        unwrap(service.upsertLabMember({ id: "done", [field]: "" } as never));
      }
      expect(unwrap(service.listMembersWithIncompleteMandatoryFields()).members).toEqual([]);
    });

    // The other half of the same change: the URN is no longer one of those fields. The member can
    // look it up from the collector link beside the input, so a blank one is chased like any other.
    it("chases a member whose only blank is the LinkedIn URN", () => {
      const service = new AdminBotService();
      unwrap(service.upsertLabMember(completeMember({ id: "urnless", privilege_level: "member" })));
      unwrap(service.upsertLabMember({ id: "urnless", linkedin_urn: "" } as never));
      const result = unwrap(service.listMembersWithIncompleteMandatoryFields());
      expect(result.members.map((member) => member.id)).toEqual(["urnless"]);
      expect(result.members[0]?.missing_fields).toEqual(["linkedin_urn"]);
    });

    // And the field this change added: a member with no 1:1 folder on file is incomplete.
    it("chases a member whose only blank is the 1:1 folder link", () => {
      const service = new AdminBotService();
      unwrap(
        service.upsertLabMember(completeMember({ id: "nofolder", privilege_level: "member" })),
      );
      unwrap(service.upsertLabMember({ id: "nofolder", one_on_one_folder_url: "" } as never));
      const result = unwrap(service.listMembersWithIncompleteMandatoryFields());
      expect(result.members[0]?.missing_fields).toEqual(["one_on_one_folder_url"]);
    });

    it("removes an earlier incomplete-profile notification when the last field is filled", async () => {
      const service = new AdminBotService(undefined, {
        executor: { execute: async () => ({ handled: true }) },
      });
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "resolved",
          name: "Resolved",
          slack_user_id: "U-RESOLVED",
          privilege_level: "member",
        }),
      );
      unwrap(await service.sendMandatoryFieldsReminders("cron", { include: "profile" }));
      expect(unwrap(service.listMemberNotifications("resolved")).notifications).toHaveLength(1);

      unwrap(
        service.upsertLabMember({
          id: "resolved",
          arr_reviewer_qualified: false,
          calendar_email: "resolved@gmail.com",
          location: "Toronto",
          research_topics: ["nlp"],
          correspondence_email: "resolved@cs.toronto.edu",
          whatsapp: "+1 555 0100",
          joined_month: "2026-03",
          affiliation: "University of Toronto",
          hours_per_week: 20,
          graduated_month: "2027-06",
          next_position: "Considering research positions",
          github_url: "https://github.com/resolved",
          linkedin_url: "https://www.linkedin.com/in/resolved",
          twitter_url: "https://x.com/resolved",
          personal_website: "https://example.com/resolved",
          linkedin_urn: "ACoAAB1234567",
          cv_url: "https://example.com/cv.pdf",
          one_on_one_folder_url: "https://drive.google.com/drive/folders/resolved",
          intake_form_url: "https://docs.google.com/forms/d/e/resolved/viewform",
          openreview_id: "~Resolved_Member1",
        }),
      );

      expect(unwrap(service.listMemberNotifications("resolved")).notifications).toEqual([]);
      expect(
        unwrap(await service.sendMandatoryFieldsReminders("cron", { include: "profile" })).created,
      ).toEqual([]);
    });

    it("reconciles a legacy incomplete-profile notification when a complete member next reads it", () => {
      const store = new AdminBotMemoryStore();
      const service = new AdminBotService(store);
      unwrap(
        service.upsertLabMember(completeMember({ id: "already-done", privilege_level: "member" })),
      );
      store.saveMemberNotification({
        id: "legacy-profile-warning",
        member_id: "already-done",
        kind: "profile",
        title: "Your profile needs some info",
        body: "Old warning",
        created_at: "2026-08-01T00:00:00.000Z",
      });

      expect(unwrap(service.listMemberNotifications("already-done")).notifications).toEqual([]);
    });

    it("sends one Slack reminder per member with an incomplete profile", async () => {
      const executor = { execute: vi.fn(async () => ({ handled: true })) };
      const service = new AdminBotService(undefined, { executor });
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "blank1",
          name: "Blank One",
          slack_user_id: "U1",
        }),
      );
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "blank2",
          name: "Blank Two",
          slack_user_id: "U2",
        }),
      );
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "full",
          name: "Full",
          arr_reviewer_qualified: false,
          calendar_email: "full@gmail.com",
          location: "Toronto",
          slack_user_id: "U3",
          research_topics: ["nlp"],
          correspondence_email: "full@cs.toronto.edu",
          whatsapp: "(+1) 555 0100",
          joined_month: "2026-03",
          affiliation: "University of Toronto",
          hours_per_week: 20,
          graduated_month: "2027-06",
          next_position: "Considering research positions",
          github_url: "https://github.com/full",
          linkedin_url: "https://www.linkedin.com/in/full",
          twitter_url: "https://x.com/full",
          personal_website: "https://example.com/full",
          linkedin_urn: "ACoAAB1234567",
          cv_url: "https://example.com/cv.pdf",
          one_on_one_folder_url: "https://drive.google.com/drive/folders/full",
          intake_form_url: "https://docs.google.com/forms/d/e/full/viewform",
          openreview_id: "~Full_Member1",
        }),
      );

      const result = unwrap(await service.sendMandatoryFieldsReminders("cron"));
      expect(result.created.map((proposal) => proposal.type)).toEqual([
        "member_nudge.send",
        "member_nudge.send",
      ]);
      const recipients = result.created.map(
        (proposal) => (proposal.target as { recipientMemberId?: string })?.recipientMemberId,
      );
      expect(recipients.sort()).toEqual(["blank1", "blank2"]);
    });

    // The gap this sweep could not see before: a full member whose profile is complete but who
    // has never told the lab when they are working. Most of what the Profile Overview page finds.
    it("chases a full member with a complete profile and an empty timeline", async () => {
      const executor = { execute: vi.fn(async () => ({ handled: true })) };
      const service = new AdminBotService(undefined, { executor });
      unwrap(service.upsertLabMember(completeMember({ id: "planner", privilege_level: "member" })));

      const result = unwrap(await service.sendMandatoryFieldsReminders("cron"));
      expect(result.created).toHaveLength(1);
      const message = (result.created[0]?.proposed_payload as { message?: string })?.message ?? "";
      expect(message).toContain("Your required profile fields are complete");
      expect(message).toContain("Your term timeline has 0 of 2 needed entries");
      expect(message).not.toContain("missing one or more required fields");
      expect(unwrap(service.listMemberNotifications("planner")).notifications[0]?.title).toBe(
        "Your profile is complete — add your term timeline",
      );
    });

    it("states the exact remaining timeline target when one entry is already saved", async () => {
      const executor = { execute: vi.fn(async () => ({ handled: true })) };
      const service = new AdminBotService(undefined, { executor });
      unwrap(
        service.upsertLabMember(
          completeMember({
            id: "one-entry",
            privilege_level: "member",
            availability: [{ start: "2026-08-03", end: "2026-08-09", hours_per_week: 20 }],
          }),
        ),
      );

      const result = unwrap(await service.sendMandatoryFieldsReminders("cron"));
      const message = (result.created[0]?.proposed_payload as { message?: string })?.message ?? "";
      expect(message).toContain("Your term timeline has 1 of 2 needed entries");
      expect(message).toContain("Add 1 more entry");
    });

    it("does not ask a collaborator when they are working", async () => {
      const executor = { execute: vi.fn(async () => ({ handled: true })) };
      const service = new AdminBotService(undefined, { executor });
      unwrap(
        service.upsertLabMember(
          completeMember({ id: "guest", privilege_level: "external_collaborator" }),
        ),
      );
      expect(unwrap(await service.sendMandatoryFieldsReminders("cron")).created).toEqual([]);
    });

    it("tells a member missing both in one message, not two", async () => {
      const executor = { execute: vi.fn(async () => ({ handled: true })) };
      const service = new AdminBotService(undefined, { executor });
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "both",
          name: "Both",
          slack_user_id: "U9",
          privilege_level: "member",
        }),
      );
      const result = unwrap(await service.sendMandatoryFieldsReminders("cron"));
      expect(result.created).toHaveLength(1);
      const message = (result.created[0]?.proposed_payload as { message?: string })?.message ?? "";
      expect(message).toContain("missing 18 required fields");
      expect(message).toContain("Your term timeline has 0 of 2 needed entries");
    });

    // The message names this member's own gap, not the lab-wide checklist. Telling somebody who is
    // short one field about eleven others is what made these reminders read as untargeted noise.
    it("names only the fields the recipient is actually missing", async () => {
      const executor = { execute: vi.fn(async () => ({ handled: true })) };
      const service = new AdminBotService(undefined, { executor });
      unwrap(
        service.upsertLabMember(
          completeMember({ id: "nearly", slack_user_id: "U7", privilege_level: "member" }),
        ),
      );
      unwrap(
        service.upsertLabMember({ receives_nudges: true, id: "nearly", whatsapp: "" } as never),
      );
      const result = unwrap(
        await service.sendMandatoryFieldsReminders("cron", { include: "profile" }),
      );
      const message = (result.created[0]?.proposed_payload as { message?: string })?.message ?? "";
      expect(message).toContain("missing one required field — WhatsApp.");
      expect(message).not.toContain("Calendar email");
    });

    it("chases only the gap the caller asked for, and only the people it named", async () => {
      const executor = { execute: vi.fn(async () => ({ handled: true })) };
      const service = new AdminBotService(undefined, { executor });
      unwrap(service.upsertLabMember(completeMember({ id: "planner", privilege_level: "member" })));
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "blank",
          name: "Blank",
          slack_user_id: "U8",
          privilege_level: "member",
        }),
      );

      // Timeline sweep: the member with a blank profile is missing that too, but this pass is
      // about term planning and says so.
      const timelineOnly = unwrap(
        await service.sendMandatoryFieldsReminders("admin", {
          include: "timeline",
          recipientIds: ["planner"],
        }),
      );
      expect(timelineOnly.created).toHaveLength(1);
      expect(
        (timelineOnly.created[0]?.target as { recipientMemberId?: string })?.recipientMemberId,
      ).toBe("planner");

      // And a profile sweep leaves the person whose only gap is the timeline alone.
      const profileOnly = unwrap(
        await service.sendMandatoryFieldsReminders("admin", { include: "profile" }),
      );
      expect(
        profileOnly.created.map(
          (proposal) => (proposal.target as { recipientMemberId?: string })?.recipientMemberId,
        ),
      ).toEqual(["blank"]);
    });

    it("leaves a member alone for three days after reminding them", async () => {
      const executor = { execute: vi.fn(async () => ({ handled: true })) };
      const service = new AdminBotService(undefined, { executor });
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "blank1",
          name: "Blank One",
          slack_user_id: "U1",
        }),
      );

      const first = unwrap(await service.sendMandatoryFieldsReminders("cron"));
      expect(first.created).toHaveLength(1);

      // The cron script may run daily; the cadence is the product's, not the schedule's, so a
      // second pass inside the window sends nothing rather than nagging.
      const second = unwrap(await service.sendMandatoryFieldsReminders("cron"));
      expect(second.created).toHaveLength(0);
    });

    it("reminds again once the window has passed", async () => {
      const executor = { execute: vi.fn(async () => ({ handled: true })) };
      const service = new AdminBotService(undefined, { executor });
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "blank1",
          name: "Blank One",
          slack_user_id: "U1",
        }),
      );

      unwrap(await service.sendMandatoryFieldsReminders("cron"));
      // Four days on, the same still-incomplete profile is fair game again.
      vi.setSystemTime(new Date(Date.now() + 4 * 24 * 60 * 60 * 1000));
      try {
        const later = unwrap(await service.sendMandatoryFieldsReminders("cron"));
        expect(later.created).toHaveLength(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it("sends nothing when every member's required fields are filled in", async () => {
      const executor = { execute: vi.fn(async () => ({ handled: true })) };
      const service = new AdminBotService(undefined, { executor });
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "full",
          name: "Full",
          arr_reviewer_qualified: false,
          calendar_email: "full@gmail.com",
          location: "Toronto",
          slack_user_id: "U1",
          research_topics: ["nlp"],
          correspondence_email: "full@cs.toronto.edu",
          whatsapp: "(+1) 555 0100",
          joined_month: "2026-03",
          affiliation: "University of Toronto",
          hours_per_week: 20,
          graduated_month: "2027-06",
          next_position: "Considering research positions",
          github_url: "https://github.com/full",
          linkedin_url: "https://www.linkedin.com/in/full",
          twitter_url: "https://x.com/full",
          personal_website: "https://example.com/full",
          linkedin_urn: "ACoAAB1234567",
          cv_url: "https://example.com/cv.pdf",
          one_on_one_folder_url: "https://drive.google.com/drive/folders/full",
          intake_form_url: "https://docs.google.com/forms/d/e/full/viewform",
          openreview_id: "~Full_Member1",
        }),
      );

      expect(unwrap(await service.sendMandatoryFieldsReminders("cron"))).toEqual({
        created: [],
        skipped: [],
      });
    });
  });

  describe("profile photo review and polish", () => {
    it("reviews active/part-time/on-leave members and nudges non-compliant ones", async () => {
      const executor = { execute: vi.fn(async () => ({ handled: true })) };
      const reviewSlackProfilePhoto = vi.fn(async ({ slackUserId }: { slackUserId: string }) => {
        return {
          compliant: slackUserId === "U-GOOD",
          issues: slackUserId === "U-GOOD" ? [] : ["face_not_clear"],
          summary: slackUserId === "U-GOOD" ? "Looks good." : "Face is not clearly visible.",
          source: "ai" as const,
        };
      });
      const service = new AdminBotService(undefined, { executor, reviewSlackProfilePhoto });
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "bad",
          name: "Needs Update",
          status: "active",
          slack_user_id: "U-BAD",
        }),
      );
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "good",
          name: "Compliant",
          status: "part_time",
          slack_user_id: "U-GOOD",
        }),
      );
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "skip",
          name: "Alumni",
          status: "alumni",
          slack_user_id: "U-SKIP",
        }),
      );

      // Default is a preview: it reviews and counts, but sends nothing.
      const preview = unwrap(await service.runProfilePhotoReviewAndReminders("cron"));
      expect(preview.dry_run).toBe(true);
      expect(preview.count).toBe(1);
      expect(preview.reviewed).toBe(2);
      expect(preview.non_compliant).toBe(1);
      expect(preview.nudges_created).toBe(0);
      expect(executor.execute).not.toHaveBeenCalled();

      // A confirm that does not match the previewed count is refused.
      const mismatch = await service.runProfilePhotoReviewAndReminders("cron", {
        dry_run: false,
        confirm: 2,
      });
      expect(mismatch.ok).toBe(false);
      expect(mismatch.status).toBe(409);
      expect(executor.execute).not.toHaveBeenCalled();

      const result = unwrap(
        await service.runProfilePhotoReviewAndReminders("cron", {
          dry_run: false,
          confirm: preview.count,
        }),
      );
      expect(result.dry_run).toBe(false);
      expect(result.reviewed).toBe(2);
      expect(result.non_compliant).toBe(1);
      expect(result.nudges_created).toBe(1);
      expect(reviewSlackProfilePhoto).toHaveBeenCalledTimes(6);
      const reviewedMember = unwrap(service.listLabMembers()).members.find(
        (member) => member.id === "bad",
      );
      expect(reviewedMember?.profile_photo_review?.assessment?.issues).toContain("face_not_clear");
    });

    it("stores polished variants and applies one through a proposal execution", async () => {
      const executor = {
        execute: vi.fn(async (proposal: { type: string }) => ({
          handled: proposal.type === "slack.profile_photo_update",
        })),
      };
      const polishSlackProfilePhoto = vi.fn(async () => ({
        image_data_url: "data:image/png;base64,aGVsbG8=",
      }));
      const service = new AdminBotService(undefined, { executor, polishSlackProfilePhoto });
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "sam",
          name: "Sam",
          slack_user_id: "U-SAM",
          status: "active",
        }),
      );

      const polished = unwrap(await service.polishOwnProfilePhoto("sam"));
      expect(polished.variants).toHaveLength(1);
      const variantId = polished.variant.id;
      const applied = unwrap(await service.applyOwnPolishedProfilePhoto("sam", variantId));
      expect(applied.variant_id).toBe(variantId);
      const updated = unwrap(service.listLabMembers()).members.find(
        (member) => member.id === "sam",
      );
      expect(updated?.profile_photo_review?.selected_variant_id).toBe(variantId);
      expect(executor.execute).toHaveBeenCalled();
    });
  });

  describe("sweepResearchThemeInvites", () => {
    const meetings = [
      { event_id: "multi", summary: "Theme: Multi-Agent Weekly" },
      { event_id: "causal", summary: "Theme: Causal LLM Meeting" },
    ];

    // slack.invite_to_channel is an auto policy, so these never sit in the pending queue. The
    // audit trail is where an auto-approved proposal is observable.
    function channelInvites(service: AdminBotService) {
      return service
        .listAuditEvents()
        .filter(
          (event) =>
            event.type === "proposal.created" &&
            String(event.details?.action_type ?? "") === "slack.invite_to_channel",
        );
    }

    function seed(service: AdminBotService): void {
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "full-multi",
          name: "Full Multi",
          member_type: "full",
          calendar_email: "full-multi@example.com",
          research_topics: ["Multi-Agent Systems"],
        }),
      );
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "coauthor-major-causal",
          name: "Major Causal",
          member_type: "coauthor-major",
          calendar_email: "major-causal@example.com",
          research_topics: ["Causal Inference"],
        }),
      );
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "coauthor-minor",
          name: "Minor Coauthor",
          member_type: "coauthor-minor",
          calendar_email: "minor@example.com",
          research_topics: ["Multi-Agent Systems"],
        }),
      );
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "departed",
          name: "Departed",
          member_type: "full, alumni",
          calendar_email: "departed@example.com",
          research_topics: ["Multi-Agent Systems"],
        }),
      );
    }

    it("invites eligible members to the meeting for each theme they match", () => {
      const service = new AdminBotService();
      seed(service);

      const result = unwrap(
        service.sweepResearchThemeInvites({ calendarId: "lab@example.com", meetings }, "cron"),
      );

      const multi = result.invited.find((row) => row.event_id === "multi");
      // The minor coauthor and the departed member both list multi-agent and are both excluded.
      expect(multi?.attendees).toEqual(["full-multi@example.com"]);
      expect(result.invited.find((row) => row.event_id === "causal")?.attendees).toEqual([
        "major-causal@example.com",
      ]);
    });

    it("proposes nothing on a second sweep once everyone is already on the event", () => {
      const service = new AdminBotService();
      seed(service);
      const settled = [
        { ...meetings[0]!, attendees: ["full-multi@example.com"] },
        { ...meetings[1]!, attendees: ["major-causal@example.com"] },
      ];

      const result = unwrap(
        service.sweepResearchThemeInvites(
          { calendarId: "lab@example.com", meetings: settled },
          "cron",
        ),
      );

      // A weekly sweep must be silent when the roster has not moved.
      expect(result.invited).toEqual([]);
    });

    it("skips a theme with two meetings rather than picking one", () => {
      const service = new AdminBotService();
      seed(service);
      const doubled = [...meetings, { event_id: "causal-2", summary: "Theme: Causal LLM Meeting" }];

      const result = unwrap(
        service.sweepResearchThemeInvites(
          { calendarId: "lab@example.com", meetings: doubled },
          "cron",
        ),
      );

      expect(result.invited.map((row) => row.event_id)).toEqual(["multi"]);
      expect(result.skipped.some((skip) => skip.member_id === "causal_llm")).toBe(true);
    });

    it("proposes the #meeting-xxx invite for each theme, using the channel the lab actually uses", () => {
      const service = new AdminBotService();
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "causal-person",
          name: "Causal Person",
          member_type: "full",
          slack_user_id: "U-CAUSAL",
          calendar_email: "causal@example.com",
          research_topics: ["Causal Inference", "LLM Post-training"],
        }),
      );

      const result = unwrap(
        service.sweepResearchThemeInvites({ calendarId: "lab@example.com" }, "cron"),
      );

      // Neither channel is named after its theme: causal LLM meets in #meeting-causality and
      // post-training in #meeting-training. Guessing from the theme name puts people elsewhere.
      expect(result.joined.map((row) => row.channel).toSorted()).toEqual([
        "meeting-causality",
        "meeting-training",
      ]);
    });

    it("does not re-invite somebody the directory already saw in the channel", () => {
      const service = new AdminBotService();
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "already-in",
          name: "Already In",
          member_type: "full",
          slack_user_id: "U-IN",
          research_topics: ["Mechanistic Interpretability"],
          slack_channels: ["meeting-mech-interp"],
        }),
      );

      const result = unwrap(
        service.sweepResearchThemeInvites({ calendarId: "lab@example.com" }, "cron"),
      );

      expect(result.joined).toEqual([]);
    });

    it("does the Slack half even with no calendar events passed in", () => {
      const service = new AdminBotService();
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "interp",
          name: "Interp",
          member_type: "coauthor-major",
          slack_user_id: "U-INTERP",
          research_topics: ["Interp"],
        }),
      );

      // A theme's channel is a fixed name this service knows; it does not need Wednesday's calendar.
      const result = unwrap(service.sweepResearchThemeInvites({ calendarId: "lab@x" }, "cron"));

      expect(result.invited).toEqual([]);
      expect(result.joined.map((row) => row.channel)).toEqual(["meeting-mech-interp"]);
    });

    it("proposes channel invites the moment a member describes their research", () => {
      const service = new AdminBotService();
      // Onboarding: the member arrives with no interests, so there is nothing to classify yet.
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "newcomer",
          name: "Newcomer",
          member_type: "full",
          slack_user_id: "U-NEW",
        }),
      );
      expect(channelInvites(service)).toEqual([]);

      // They fill in the profile. No sweep has run; the invite is proposed on the write itself.
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "newcomer",
          name: "Newcomer",
          member_type: "full",
          slack_user_id: "U-NEW",
          research_topics: ["Adversarial Robustness"],
        }),
      );
      expect(channelInvites(service)).toHaveLength(1);
    });

    it("proposes nothing on a re-save, and removes nobody when a topic is dropped", () => {
      const service = new AdminBotService();
      const write = (topics: string[]) =>
        unwrap(
          service.upsertLabMember({
            receives_nudges: true,
            id: "shifting",
            name: "Shifting",
            member_type: "full",
            slack_user_id: "U-SHIFT",
            research_topics: topics,
          }),
        );
      write(["Adversarial Robustness"]);
      write(["Adversarial Robustness"]);
      // Dropping the topic is not a reason to take somebody out of a room they have been in.
      write(["Reasoning"]);

      expect(channelInvites(service)).toHaveLength(1);
    });

    it("proposes no channel invite for somebody outside the eligible types", () => {
      const service = new AdminBotService();
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "minor",
          name: "Minor",
          member_type: "coauthor-minor",
          slack_user_id: "U-MINOR",
          research_topics: ["Adversarial Robustness"],
        }),
      );
      expect(channelInvites(service)).toEqual([]);
    });

    it("reports a member with no calendar_email instead of dropping them silently", () => {
      const service = new AdminBotService();
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "no-email",
          name: "No Email",
          member_type: "full",
          research_topics: ["Multi-Agent"],
        }),
      );

      const result = unwrap(
        service.sweepResearchThemeInvites({ calendarId: "lab@example.com", meetings }, "cron"),
      );

      expect(result.invited).toEqual([]);
      expect(result.skipped).toContainEqual({
        member_id: "no-email",
        reason: "member has no usable calendar or contact email",
      });
    });
  });

  describe("birthday", () => {
    function birthdayProposals(service: AdminBotService) {
      return unwrap(service.listPending()).proposals.filter(
        (proposal) => proposal.type === "calendar.create_birthday",
      );
    }

    it("proposes a calendar event when a birthday is first set, and not on an unrelated re-save", () => {
      const service = new AdminBotService();
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          member_type: "full",
          id: "ada",
          name: "Ada",
          birthday: "03-14",
        }),
      );
      expect(birthdayProposals(service)).toHaveLength(1);

      // Saving the profile again without touching the birthday must not stack a second card on an
      // admin's approval queue.
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          member_type: "full",
          id: "ada",
          name: "Ada Attendee",
          birthday: "03-14",
        }),
      );
      expect(birthdayProposals(service)).toHaveLength(1);
    });

    it("proposes again when the date is corrected", () => {
      const service = new AdminBotService();
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          member_type: "full",
          id: "ada",
          name: "Ada",
          birthday: "03-14",
        }),
      );
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          member_type: "full",
          id: "ada",
          name: "Ada",
          birthday: "03-15",
        }),
      );
      expect(birthdayProposals(service)).toHaveLength(1);
    });

    it("proposes nothing for a member without a birthday", () => {
      const service = new AdminBotService();
      unwrap(service.upsertLabMember({ receives_nudges: true, id: "ada", name: "Ada" }));
      expect(birthdayProposals(service)).toHaveLength(0);
    });

    it("creates on gaining eligibility and withdraws pending events on losing it", () => {
      const service = new AdminBotService();
      unwrap(
        service.upsertLabMember({
          id: "birthday-member",
          name: "Test",
          birthday: "03-14",
          member_type: "coauthor-minor",
        }),
      );
      expect(birthdayProposals(service)).toHaveLength(0);
      unwrap(
        service.upsertLabMember({
          id: "birthday-member",
          name: "Test",
          member_type: "coauthor-major",
        }),
      );
      expect(birthdayProposals(service)).toHaveLength(1);
      unwrap(
        service.upsertLabMember({
          id: "birthday-member",
          name: "Test",
          member_type: "coauthor-minor",
        }),
      );
      expect(birthdayProposals(service)).toHaveLength(0);
      unwrap(service.upsertLabMember({ id: "birthday-member", name: "Test", member_type: "full" }));
      expect(birthdayProposals(service)).toHaveLength(1);
    });

    it.each(["role", "clear", "delete"])(
      "queues exact recurring-event removal for %s",
      async (change) => {
        const service = new AdminBotService(undefined, {
          executor: {
            execute: async () => ({ handled: true, artifacts: { event_id: "birthday-series" } }),
          },
        });
        unwrap(
          service.upsertLabMember({
            id: "birthday-member",
            name: "Test",
            birthday: "03-14",
            member_type: "full",
          }),
        );
        const proposal = birthdayProposals(service)[0];
        unwrap(
          service.approve(proposal.id, {
            payload_hash: proposal.payload_hash,
            approver_role: "admin",
          }),
        );
        unwrap(await service.execute(proposal.id, { dry_run: false }));
        if (change === "delete")
          unwrap(
            service.deleteLabMember({ memberId: "birthday-member", actorId: "admin", force: true }),
          );
        else
          unwrap(
            service.upsertLabMember({
              id: "birthday-member",
              name: "Test",
              ...(change === "role" ? { member_type: "coauthor-minor" } : { birthday: "" }),
            }),
          );
        const removals = unwrap(service.listPending()).proposals.filter(
          (p) => p.type === "calendar.cancel",
        );
        expect(removals).toHaveLength(1);
        expect(removals[0].proposed_payload).toEqual(
          expect.objectContaining({ event_id: "birthday-series" }),
        );
        expect(removals[0].status).toBe("pending");
      },
    );

    it("rejects a birthday carrying a year", () => {
      const service = new AdminBotService();
      const result = service.upsertLabMember({
        receives_nudges: true,
        id: "ada",
        name: "Ada",
        birthday: "1990-03-14",
      });
      expect(result.ok).toBe(false);
    });
  });

  it("invites an entitled member after automatic Slack linking without manual profile fields", async () => {
    const execute = vi.fn(async (_proposal: AdminBotStoredProposal) => ({ handled: true }));
    const service = new AdminBotService(undefined, { executor: { execute } });
    unwrap(
      service.upsertLabMember({
        id: "linked",
        name: "Synthetic Member",
        member_type: "full",
        email: "linked@example.com",
      }),
    );
    await service.refreshMemberDirectoryFromSlack(
      { resolveSlackUserIdsByEmail: async () => new Map([["linked@example.com", "U123ABC"]]) },
      "admin",
    );
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(2));
    expect(execute.mock.calls.map(([proposal]) => proposal.proposed_payload)).toEqual(
      expect.arrayContaining([
        { channel: "jinesis-active", user_id: "U123ABC" },
        { channel: "random-active", user_id: "U123ABC" },
      ]),
    );
    await service.refreshMemberDirectoryFromSlack(
      { resolveSlackUserIdsByEmail: async () => new Map() },
      "admin",
    );
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it("does not invite unclassified members or malformed Slack identities", async () => {
    const execute = vi.fn(async (_proposal: AdminBotStoredProposal) => ({ handled: true }));
    const service = new AdminBotService(undefined, { executor: { execute } });
    unwrap(service.upsertLabMember({ id: "unknown", name: "Unknown", slack_user_id: "U123ABC" }));
    unwrap(
      service.upsertLabMember({
        id: "invalid",
        name: "Invalid",
        member_type: "full",
        slack_user_id: "username",
      }),
    );
    await Promise.resolve();
    expect(execute).not.toHaveBeenCalled();
  });

  it("defers invitations for imported linked records until directory reconciliation", async () => {
    const execute = vi.fn(async (_proposal: AdminBotStoredProposal) => ({ handled: true }));
    const store = new AdminBotMemoryStore();
    const service = new AdminBotService(store, { executor: { execute } });
    unwrap(
      service.upsertLabMember({
        id: "imported",
        name: "Imported",
        member_type: "full",
        slack_user_id: "U123ABC",
      }),
    );
    expect(store.listProposalsByType("slack.invite_to_channel")).toEqual([]);
    expect(execute).not.toHaveBeenCalled();
    await service.refreshMemberDirectoryFromSlack({}, "admin");
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(2));
  });

  it.each([
    { member_type: "full", allowed: true },
    { member_type: "coauthor-major", allowed: true },
    { member_type: "full", status: "alumni" as const, allowed: true },
    { member_type: "full, alumni", allowed: true },
    { member_type: "alumni, coauthor-major", allowed: true },
    { member_type: "own-pace-advisee", allowed: true },
    { member_type: "coauthor-minor", allowed: false },
    { member_type: "alumni", allowed: false },
    { collaborator_subgroup: "own_pace_advisee" as const, allowed: true },
    { collaborator_subgroup: "coauthor_major" as const, allowed: true },
    { allowed: false },
  ])(
    "limits active-channel invitations to full, coauthor-major and own-pace advisees: %j",
    async ({ allowed, ...fields }) => {
      const execute = vi.fn(async (_proposal: AdminBotStoredProposal) => ({ handled: true }));
      const store = new AdminBotMemoryStore();
      const service = new AdminBotService(store, { executor: { execute } });
      unwrap(service.upsertLabMember({ id: "eligible-test", name: "Synthetic Member", ...fields }));
      // Exercise both immediate linking and the directory catch-up path.
      unwrap(
        service.upsertLabMember({
          id: "eligible-test",
          name: "Synthetic Member",
          slack_user_id: "U123ABC",
        }),
      );
      await service.refreshMemberDirectoryFromSlack({}, "admin");
      if (allowed) {
        await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(2));
        expect(execute.mock.calls.map(([proposal]) => proposal.proposed_payload)).toEqual(
          expect.arrayContaining([
            { channel: "jinesis-active", user_id: "U123ABC" },
            { channel: "random-active", user_id: "U123ABC" },
          ]),
        );
      } else {
        expect(store.listProposalsByType("slack.invite_to_channel")).toEqual([]);
        expect(execute).not.toHaveBeenCalled();
      }
    },
  );

  it("catches up previously linked eligible members and retries audited connector failures", async () => {
    const store = new AdminBotMemoryStore();
    store.saveLabMember({
      id: "existing",
      name: "Existing",
      privilege_level: "member",
      member_type: "full",
      slack_user_id: "U123ABC",
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    });
    const execute = vi
      .fn(async (_proposal: AdminBotStoredProposal) => ({ handled: true }))
      .mockRejectedValueOnce(new Error("Slack unavailable"));
    const service = new AdminBotService(store, { executor: { execute } });
    await service.refreshMemberDirectoryFromSlack({}, "admin");
    await vi.waitFor(() =>
      expect(service.listAuditEvents().some((event) => event.type === "execution.failed")).toBe(
        true,
      ),
    );
    await service.refreshMemberDirectoryFromSlack({}, "admin");
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(3));
    await service.refreshMemberDirectoryFromSlack({}, "admin");
    expect(execute).toHaveBeenCalledTimes(3);
  });

  describe("refreshMemberDirectoryFromSlack", () => {
    it("backfills slack_user_id by email match and leaves an already-linked member alone", async () => {
      const service = new AdminBotService();
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "unlinked",
          name: "Unlinked",
          email: "unlinked@cs.toronto.edu",
        }),
      );
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "already-linked",
          name: "Already Linked",
          email: "already@cs.toronto.edu",
          slack_user_id: "U-EXISTING",
        }),
      );
      const resolveSlackUserIdsByEmail = vi.fn(async (emails: string[]) => {
        expect(emails).toEqual(["unlinked@cs.toronto.edu"]);
        return new Map([["unlinked@cs.toronto.edu", "U-NEW"]]);
      });

      const result = unwrap(
        await service.refreshMemberDirectoryFromSlack(
          { resolveSlackUserIdsByEmail },
          "admin-actor",
        ),
      );

      expect(result.idsResolved).toBe(1);
      const members = unwrap(service.listLabMembers()).members;
      expect(members.find((m) => m.id === "unlinked")?.slack_user_id).toBe("U-NEW");
      expect(members.find((m) => m.id === "already-linked")?.slack_user_id).toBe("U-EXISTING");
      expect(service.listAuditEvents().map((event) => event.type)).toContain(
        "member_directory.slack_synced",
      );
    });

    it("leaves a stored timezone alone when the Slack lookup never answered", async () => {
      const service = new AdminBotService();
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "m1",
          name: "Ada",
          slack_user_id: "U1",
          timezone: "America/Toronto",
        }),
      );

      // An empty map is what a failed transport produces. Read as an answer it wipes the roster;
      // timezone is mandatory, so that quietly makes every profile incomplete.
      const result = unwrap(
        await service.refreshMemberDirectoryFromSlack(
          { fetchSlackTimezones: async () => new Map<string, string | null>() },
          "cron",
        ),
      );

      expect(result.timezonesChecked).toBe(0);
      expect(result.timezonesUpdated).toBe(0);
      expect(unwrap(service.listLabMembers()).members[0]?.timezone).toBe("America/Toronto");
    });

    it("syncs timezone from Slack and clears it when Slack has nothing", async () => {
      const service = new AdminBotService();
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "stale-tz",
          name: "Stale Timezone",
          email: "stale@cs.toronto.edu",
          slack_user_id: "U1",
          timezone: "America/Chicago",
        }),
      );
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "no-slack-tz",
          name: "No Slack Timezone",
          email: "noslacktz@cs.toronto.edu",
          slack_user_id: "U2",
          timezone: "America/Denver",
        }),
      );
      const fetchSlackTimezones = vi.fn(async (ids: string[]) => {
        expect(ids.sort()).toEqual(["U1", "U2"]);
        // U1 has a zone; U2 was asked and Slack had none, which is null rather than absent.
        return new Map<string, string | null>([
          ["U1", "America/Toronto"],
          ["U2", null],
        ]);
      });

      const result = unwrap(
        await service.refreshMemberDirectoryFromSlack({ fetchSlackTimezones }, "admin-actor"),
      );

      expect(result.timezonesChecked).toBe(2);
      expect(result.timezonesUpdated).toBe(2);
      const members = unwrap(service.listLabMembers()).members;
      expect(members.find((m) => m.id === "stale-tz")?.timezone).toBe("America/Toronto");
      expect(members.find((m) => m.id === "no-slack-tz")?.timezone).toBeUndefined();
    });

    it("appends a slack_timezone observation when the zone changes, and none when it repeats", async () => {
      const service = new AdminBotService();
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "traveller",
          name: "Zhijing",
          slack_user_id: "U-ZJ",
          timezone: "America/Toronto",
        }),
      );
      const zone = { value: "Europe/Amsterdam" };
      const fetchSlackTimezones = async () =>
        new Map<string, string | null>([["U-ZJ", zone.value]]);

      unwrap(await service.refreshMemberDirectoryFromSlack({ fetchSlackTimezones }, "cron"));
      const afterMove = unwrap(service.listMemberLocations("traveller")).locations;
      expect(afterMove).toHaveLength(1);
      expect(afterMove[0]?.source).toBe("slack_timezone");
      // Stored as a zone, under a source that says where it came from -- never as a country.
      expect(afterMove[0]?.timezone).toBe("Europe/Amsterdam");
      expect(afterMove[0]?.country).toBeUndefined();
      // The Slack zone is itself the clock, so the collection instant is stamped in it: a local
      // stamp that ends in the observed zone's offset, not a bare UTC Z.
      expect(afterMove[0]?.observed_at_local).toMatch(/[+-]\d{2}:\d{2}$/u);

      // A daily sync of somebody who has not moved must append nothing.
      unwrap(await service.refreshMemberDirectoryFromSlack({ fetchSlackTimezones }, "cron"));
      expect(unwrap(service.listMemberLocations("traveller")).locations).toHaveLength(1);

      zone.value = "America/Toronto";
      unwrap(await service.refreshMemberDirectoryFromSlack({ fetchSlackTimezones }, "cron"));
      expect(unwrap(service.listMemberLocations("traveller")).locations).toHaveLength(2);
    });

    it("records no observation when Slack clears the zone", async () => {
      const service = new AdminBotService();
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "cleared",
          name: "Cleared",
          slack_user_id: "U-C",
          timezone: "Europe/Zurich",
        }),
      );

      // Slack having no answer is not evidence that anyone went anywhere.
      unwrap(
        await service.refreshMemberDirectoryFromSlack(
          { fetchSlackTimezones: async () => new Map<string, string | null>([["U-C", null]]) },
          "cron",
        ),
      );

      expect(unwrap(service.listMemberLocations("cleared")).locations).toEqual([]);
    });

    it("leaves timezone untouched for a member with no slack_user_id", async () => {
      const service = new AdminBotService();
      unwrap(
        service.upsertLabMember({
          receives_nudges: true,
          id: "no-slack",
          name: "No Slack",
          email: "noslack@cs.toronto.edu",
          timezone: "America/Toronto",
        }),
      );
      const fetchSlackTimezones = vi.fn(async () => new Map<string, string>());

      const result = unwrap(
        await service.refreshMemberDirectoryFromSlack({ fetchSlackTimezones }, "admin-actor"),
      );

      expect(result.timezonesChecked).toBe(0);
      expect(fetchSlackTimezones).toHaveBeenCalledWith([]);
      expect(unwrap(service.listLabMembers()).members[0]?.timezone).toBe("America/Toronto");
    });
  });
});
