import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import type { AdminBotLabMember } from "../contracts/actions.js";
import {
  createOpenReviewAlumniStore,
  OPENREVIEW_REFRESH_MS,
} from "../persistence/sqlite.openreview-alumni.js";
import { OpenReviewAlumni } from "./openreview-alumni.js";

const PHASE_ONE = Date.parse("2026-06-20T00:00:00Z");
const ALUMNI = "~Fixture_Alumnus1";
const CURRENT = "~Fixture_Student1";
const COAUTHOR = "~Fixture_Coauth1";
const PRIVATE_COAUTHOR = "~Fixture_Private1";
const roster: AdminBotLabMember[] = [
  { id: "alum", name: "Fixture alum", status: "alumni", openreview_id: ALUMNI },
  {
    id: "student",
    name: "Fixture student",
    status: "active",
    research_topics: ["Language Models"],
    openreview_id: CURRENT,
  },
];

function fixturePaper(id: string, title: string, authorIds: string[], date: number) {
  return {
    id,
    forum: id,
    pdate: date,
    readers: ["everyone"],
    content: {
      title: { value: title },
      authorids: { value: authorIds },
      venue: { value: "Fixture Conference" },
      venueid: { value: "Fixture.org/2026/Conference" },
      keywords: { value: ["language models"] },
    },
  };
}

function affiliation(start: number | string, end: number | null, name: string, position: string) {
  return { start, end, position, institution: { name } };
}

it("imports an alumni fixture, exports public rows, then updates only changed papers after 90 days", async () => {
  using database = new DatabaseSync(":memory:");
  const db = createOpenReviewAlumniStore(database);
  let now = PHASE_ONE;
  const authors = [ALUMNI, COAUTHOR, PRIVATE_COAUTHOR, CURRENT];
  const first = fixturePaper("old-paper", "Fixture accepted paper", authors, now - 1);
  const later = fixturePaper(
    "new-paper",
    "Fixture new result",
    authors,
    now + OPENREVIEW_REFRESH_MS,
  );
  const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname === "/login") {
      return Response.json({ token: "fixture-token" });
    }
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer fixture-token");
    if (url.pathname === "/profiles/search") {
      expect(init?.method).toBe("POST");
      const { ids } = JSON.parse(String(init?.body)) as { ids: string[] };
      return Response.json({
        profiles: ids.map((id) => ({
          id,
          readers: id === PRIVATE_COAUTHOR ? ["~"] : ["everyone"],
          content: {
            history:
              id === ALUMNI
                ? [
                    ...(now === PHASE_ONE
                      ? [affiliation(2021, 2025, "Fixture old university", "Student")]
                      : []),
                    affiliation("2026-06", null, "Fixture new university", "Researcher"),
                    affiliation("2026-06", null, "Fixture new university", "Researcher"),
                    ...(now > PHASE_ONE
                      ? [affiliation("2026-09", null, "Fixture institute", "Fellow")]
                      : []),
                  ]
                : [
                    affiliation(
                      2023,
                      null,
                      id === COAUTHOR
                        ? "Alpha University"
                        : id === CURRENT
                          ? "Zeta Institute"
                          : "Confidential institution",
                      "Student",
                    ),
                  ],
          },
        })),
      });
    }
    expect(url.pathname).toBe("/notes");
    if (now > PHASE_ONE) {
      expect(url.searchParams.get("mintmdate")).toBe(String(PHASE_ONE));
      return Response.json({ notes: [later] });
    }
    expect(url.searchParams.has("mintmdate")).toBe(false);
    return Response.json({
      notes: [
        first,
        { ...first, id: "private", forum: "private", readers: ["~"] },
        { ...first, id: "comment" },
        { ...first, id: "no-acceptance", forum: "no-acceptance", pdate: null },
        {
          ...first,
          id: "private-title",
          forum: "private-title",
          content: { ...first.content, title: { value: "private title", readers: ["~"] } },
        },
      ],
    });
  });
  const worker = new OpenReviewAlumni(db, () => roster, {
    username: "fixture@example.test",
    password: "fixture",
    fetchImpl,
    now: () => now,
  });
  await worker.sweep();
  expect(
    database.prepare("SELECT COUNT(*) AS count FROM adminbot_openreview_publications").get()?.count,
  ).toBe(1);
  expect(
    database.prepare("SELECT COUNT(*) AS count FROM adminbot_openreview_member_publications").get()
      ?.count,
  ).toBe(2);
  const calls = fetchImpl.mock.calls.length;
  const result = await worker.export(roster[0]);
  expect(fetchImpl).toHaveBeenCalledTimes(calls);
  expect(result).toMatchObject({
    status: "ready",
    data: {
      openreview_id: ALUMNI,
      affiliations: [
        {
          start_month: null,
          end_month: null,
          start_year: 2021,
          end_year: 2025,
          position: "Student",
        },
        {
          start_month: "2026-06",
          end_month: null,
          start_year: 2026,
          affiliation: "Fixture new university",
        },
      ],
      publications: [
        {
          year: 2026,
          publication_title: first.content.title.value,
          venue: "Fixture Conference",
          collaborators_affiliations: ["Alpha University", "Zeta Institute"],
        },
      ],
    },
  });
  expect(worker.report()).toMatchObject({
    members_with_data: 2,
    members_with_openreview_id: 2,
    groups: [
      { alumnus: "Fixture alum", members: ["Fixture student"], shared_topics: ["language models"] },
    ],
  });
  expect(worker.report().newsletter.match(/Fixture accepted paper/gu)).toHaveLength(1);
  expect(worker.report().newsletter).toContain("Fixture Conference");

  now += OPENREVIEW_REFRESH_MS + 1;
  await worker.sweep();
  const refreshed = await worker.export(roster[0]);
  expect(
    refreshed.status === "ready" &&
      refreshed.data.publications.map((paper) => paper.publication_title),
  ).toEqual(["Fixture accepted paper", "Fixture new result"]);
  expect(
    refreshed.status === "ready" && refreshed.data.affiliations.map((entry) => entry.affiliation),
  ).toEqual(["Fixture old university", "Fixture new university", "Fixture institute"]);
  expect(
    database.prepare("SELECT COUNT(*) AS count FROM adminbot_openreview_publications").get()?.count,
  ).toBe(2);
  expect(worker.report().newsletter).toContain("Fixture institute");
  expect(worker.report().newsletter).toContain("Fixture new result");
  expect(worker.report().newsletter).not.toContain("Fixture accepted paper");
  worker.close();
});

it("migrates old OpenReview snapshots to shared paper rows while preserving a pending cursor", () => {
  using database = new DatabaseSync(":memory:");
  database.exec(
    "CREATE TABLE adminbot_openreview_scans (member_id TEXT PRIMARY KEY, scan_json TEXT NOT NULL)",
  );
  const insert = database.prepare("INSERT INTO adminbot_openreview_scans VALUES (?, ?)");
  const paper = {
    id: "shared",
    year: 2026,
    title: "Fixture paper",
    acceptedAt: PHASE_ONE,
    authorIds: [ALUMNI, CURRENT],
    keywords: [],
  };
  for (const member of roster) {
    insert.run(
      member.id,
      JSON.stringify({
        profileId: member.openreview_id,
        refreshedAt: PHASE_ONE,
        affiliations: [],
        papers: [paper],
        pending: {
          startedAt: PHASE_ONE,
          after: "saved-cursor",
          authorIndex: 0,
          authorIds: [member.openreview_id],
          affiliations: [],
          papers: [paper],
        },
      }),
    );
  }
  const store = createOpenReviewAlumniStore(database);
  expect(
    database.prepare("SELECT COUNT(*) AS count FROM adminbot_openreview_publications").get()?.count,
  ).toBe(1);
  for (const member of roster) {
    expect(store.scan(member.id)).toMatchObject({
      papers: [paper],
      pending: { after: "saved-cursor" },
    });
    const saved = String(
      database
        .prepare("SELECT scan_json FROM adminbot_openreview_scans WHERE member_id = ?")
        .get(member.id)?.scan_json,
    );
    expect(JSON.parse(saved)).not.toHaveProperty("papers");
  }
});

it("fills in venues for existing cache rows once without exposing restricted venue fields", async () => {
  using database = new DatabaseSync(":memory:");
  const db = createOpenReviewAlumniStore(database);
  const now = PHASE_ONE;
  const shown = fixturePaper("shown", "Paper with public venue", [ALUMNI], now - 1);
  const restricted = fixturePaper("restricted", "Paper with restricted venue", [ALUMNI], now - 1);
  db.saveProfile(ALUMNI, {
    id: ALUMNI,
    aliases: [ALUMNI],
    history: [],
    found: true,
    checkedAt: now,
  });
  db.saveScan(roster[0].id, {
    profileId: ALUMNI,
    refreshedAt: now - 60_000,
    affiliations: [],
    papers: [shown, restricted].map((paper) => ({
      id: paper.id,
      title: paper.content.title.value,
      year: 2026,
      acceptedAt: paper.pdate,
      authorIds: [ALUMNI],
      keywords: [],
    })),
  });
  const fetchImpl = vi.fn<typeof fetch>(async (input) => {
    const url = new URL(String(input));
    if (url.pathname === "/login") {
      return Response.json({ token: "fixture-token" });
    }
    expect(url.pathname).toBe("/notes");
    expect(url.searchParams.get("content.authorids")).toBe(ALUMNI);
    expect(url.searchParams.has("mintmdate")).toBe(false);
    return Response.json({
      notes: [
        shown,
        {
          ...restricted,
          content: {
            ...restricted.content,
            venue: { value: "Restricted venue", readers: ["~Fixture_Coauth1"] },
            venueid: { value: "Restricted.org/2026/Conference", readers: ["~Fixture_Coauth1"] },
          },
        },
      ],
    });
  });
  const worker = new OpenReviewAlumni(db, () => roster.slice(0, 1), {
    username: "fixture@example.test",
    password: "fixture",
    fetchImpl,
    now: () => now,
  });
  await worker.sweep();
  await worker.sweep();
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  expect(worker.rosterExport().members[0].publications).toMatchObject([
    { publication_title: "Paper with public venue", venue: "Fixture Conference" },
    { publication_title: "Paper with restricted venue", venue: null },
  ]);
  expect(worker.report().newsletter).toContain("Fixture Conference");
  expect(worker.report().newsletter).not.toContain("Restricted venue");
  worker.close();
});

it("imports a 100-member roster across rolling hourly windows and preserves the budget across worker replacement", async () => {
  using database = new DatabaseSync(":memory:");
  const db = createOpenReviewAlumniStore(database);
  const members: AdminBotLabMember[] = Array.from({ length: 100 }, (_, index) => ({
    id: "member-" + index,
    name: "Fixture " + index,
    openreview_id: "~Fixture" + (index + 1),
  }));
  let now = PHASE_ONE;
  const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname === "/login") {
      return Response.json({ token: "fixture-token" });
    }
    if (url.pathname === "/profiles/search") {
      const { ids } = JSON.parse(String(init?.body)) as { ids: string[] };
      return Response.json({
        profiles: ids.map((id) => ({ id, readers: ["everyone"], content: {} })),
      });
    }
    return Response.json({ notes: [] });
  });
  const options = { username: "fixture", password: "fixture", now: () => now, fetchImpl };
  const first = new OpenReviewAlumni(db, () => members, options);
  await first.sweep();
  expect(fetchImpl).toHaveBeenCalledTimes(18);
  expect(first.report().members_with_data).toBe(16);
  first.close();

  const restarted = new OpenReviewAlumni(
    createOpenReviewAlumniStore(database),
    () => members,
    options,
  );
  const waiting = await restarted.export(members[99]);
  expect(waiting).toEqual({ status: "pending", retry_at: new Date(now + 3_600_000).toISOString() });
  expect(fetchImpl).toHaveBeenCalledTimes(18);
  for (let hour = 0; hour < 7; hour++) {
    const previousCalls = fetchImpl.mock.calls.length;
    now += 3_600_000;
    await restarted.sweep();
    expect(fetchImpl.mock.calls.length - previousCalls).toBeLessThanOrEqual(18);
  }
  expect(restarted.report().members_with_data).toBe(100);
  expect(await restarted.export(members[99])).toMatchObject({ status: "ready" });
  restarted.close();
});

it("honors Retry-After and resumes a saved partial page without fetching it again", async () => {
  using database = new DatabaseSync(":memory:");
  const db = createOpenReviewAlumniStore(database);
  let now = PHASE_ONE;
  const fetchImpl = vi.fn<typeof fetch>(async (input) => {
    const url = new URL(String(input));
    if (url.pathname === "/login") {
      return Response.json({ token: "fixture-token" });
    }
    if (url.pathname === "/profiles/search") {
      return Response.json({ profiles: [{ id: ALUMNI, readers: ["everyone"] }] });
    }
    if (url.searchParams.get("after") === "paper-99") {
      if (now === PHASE_ONE) {
        return new Response(null, { status: 429, headers: { "Retry-After": "7200" } });
      }
      return Response.json({ notes: [] });
    }
    return Response.json({
      notes: Array.from({ length: 100 }, (_, index) =>
        fixturePaper("paper-" + index, "Fixture publication " + index, [ALUMNI], now - 1),
      ),
    });
  });
  const worker = new OpenReviewAlumni(db, () => roster.slice(0, 1), {
    username: "fixture",
    password: "fixture",
    now: () => now,
    fetchImpl,
  });
  expect(await worker.export(roster[0])).toEqual({
    status: "pending",
    retry_at: new Date(now + 7_200_000).toISOString(),
  });
  const callsBefore = fetchImpl.mock.calls.length;
  now += 7_200_000;
  const result = await worker.export(roster[0]);
  expect(result.status === "ready" && result.data.publications).toHaveLength(100);
  expect(fetchImpl.mock.calls.length - callsBefore).toBe(1);
  worker.close();
});
