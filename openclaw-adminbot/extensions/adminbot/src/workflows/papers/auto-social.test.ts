// Which papers get automatic announcement drafts, and which drafts are held back for the author.
import { describe, expect, it } from "vitest";
import type { AdminBotPaperRecord } from "../../contracts/actions.js";
import type { AdminBotSocialDraftRecord } from "../../contracts/paper-cycle.js";
import type { AdminBotPaperSlotRecord } from "../../contracts/paper-slots.js";
import { autoSocialHoldReasons, autoSocialTasks, resolveAutoSocialConfig } from "./auto-social.js";

const NOW = new Date("2027-03-10T12:00:00Z");
const RECENT = "https://arxiv.org/abs/2703.01234";
const DRIVE = "https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/view";

const paper = (fields: Partial<AdminBotPaperRecord> = {}) =>
  ({
    id: "p1",
    title: "Counting Causes",
    authors: ["Ada Lovelace"],
    stage: "internal_review",
    created_at: "2027-03-01T00:00:00Z",
    updated_at: "2027-03-09T00:00:00Z",
    last_activity_at: "2027-03-09T00:00:00Z",
    ...fields,
  }) as AdminBotPaperRecord;

const slot = (name: string, fields: Partial<AdminBotPaperSlotRecord> = {}) =>
  ({
    paper_id: "p1",
    slot: name,
    status: "provided",
    provided_at: "2027-03-08T00:00:00Z",
    ...fields,
  }) as AdminBotPaperSlotRecord;

const draft = (platform: "x" | "linkedin", status = "draft") =>
  ({ id: `d-${platform}`, paper_id: "p1", platform, status }) as AdminBotSocialDraftRecord;

const arxiv = (url = RECENT) => slot("arxiv", { url });
const drive = (fields: Partial<AdminBotPaperSlotRecord> = {}) => [
  slot("pdf_ready"),
  slot("drive_pdf_arxiv", { url: DRIVE, ...fields }),
];

const platforms = (
  stored: AdminBotPaperSlotRecord[],
  options: {
    paper?: Partial<AdminBotPaperRecord>;
    drafts?: AdminBotSocialDraftRecord[];
    arxivOnly?: boolean;
  } = {},
) =>
  autoSocialTasks(paper(options.paper), stored, options.drafts ?? [], NOW, {
    windowDays: 45,
    arxivOnly: options.arxivOnly ?? false,
  }).map((task) => task.platform);

describe("papers due an automatic draft", () => {
  it("writes both platforms for a paper newly on arXiv, linking the paper", () => {
    const tasks = autoSocialTasks(paper(), [arxiv()], [], NOW, {
      windowDays: 45,
      arxivOnly: false,
    });
    expect(tasks.map((task) => [task.platform, task.source.kind])).toEqual([
      ["linkedin", "arxiv"],
      ["x", "arxiv"],
    ]);
    expect(tasks[0]?.url).toContain("2703.01234");
  });

  it("dates an arXiv paper by its ID, not by when the link was added", () => {
    expect(platforms([arxiv("https://arxiv.org/abs/2403.01234")])).toEqual([]);
  });

  it("takes a recent Drive copy as ready, even if the PDF step was never ticked", () => {
    expect(platforms(drive())).toEqual(["linkedin", "x"]);
    expect(platforms(drive().slice(1))).toEqual(["linkedin", "x"]);
    expect(platforms([slot("pdf_ready")])).toEqual([]);
    expect(platforms(drive({ provided_at: undefined }))).toEqual([]);
    expect(platforms(drive({ provided_at: "2026-11-01T00:00:00Z" }))).toEqual([]);
  });

  it("waits for arXiv when told to read public PDFs only", () => {
    expect(platforms(drive(), { arxivOnly: true })).toEqual([]);
    expect(platforms([arxiv()], { arxivOnly: true })).toEqual(["linkedin", "x"]);
  });

  it("leaves a platform alone once anyone has drafted it, even if that draft was replaced", () => {
    expect(platforms([arxiv()], { drafts: [draft("x")] })).toEqual(["linkedin"]);
    expect(platforms([arxiv()], { drafts: [draft("linkedin", "superseded")] })).toEqual(["x"]);
  });

  it("leaves a platform alone when its step is waived or already posted", () => {
    expect(platforms([arxiv(), slot("x_draft", { status: "waived" })])).toEqual(["linkedin"]);
    expect(
      platforms([arxiv(), slot("linkedin_post", { url: "https://www.linkedin.com/posts/a" })]),
    ).not.toContain("linkedin");
  });

  it("does nothing for a refused link or a paper with no PDF", () => {
    expect(platforms([slot("arxiv", { url: RECENT, status: "invalid" })])).toEqual([]);
    expect(platforms([])).toEqual([]);
  });
});

describe("drafts held for the author", () => {
  const hold = (pdfTitle: string, issues: string[] = []) =>
    autoSocialHoldReasons({ cardTitle: "Counting Causes in Language Models", pdfTitle, issues });

  it("accepts a renamed paper and a missing X handle", () => {
    expect(hold("Counting Causes: A Study", ["Confirm X credit for Ada Lovelace."])).toEqual([]);
  });

  it("holds on any other problem, and on a PDF of another paper", () => {
    expect(hold("Counting Causes", ["The post is too long."])).toEqual(["The post is too long."]);
    expect(hold("Protein Folding at Scale")).toHaveLength(1);
    expect(hold("")).toHaveLength(1);
  });
});

describe("settings", () => {
  it("is on by default and ignores values out of range", () => {
    expect(resolveAutoSocialConfig({})).toEqual({
      enabled: true,
      configured: false,
      windowDays: 45,
      papersPerRun: 2,
      arxivOnly: false,
    });
    expect(
      resolveAutoSocialConfig({
        ADMINBOT_AUTO_SOCIAL_ENABLED: "0",
        ADMINBOT_AUTO_SOCIAL_ARXIV_ONLY: "1",
        ADMINBOT_AUTO_SOCIAL_WINDOW_DAYS: "-3",
        ADMINBOT_AUTO_SOCIAL_PAPERS_PER_RUN: "99",
        OPENROUTER_API_KEY: "synthetic",
      }),
    ).toEqual({
      enabled: false,
      configured: true,
      windowDays: 45,
      papersPerRun: 2,
      arxivOnly: true,
    });
  });
});
