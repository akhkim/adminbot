// Which paper records the daily duplicate pass asks about. A false match costs one question to an
// author, a missed one leaves two records drifting apart, so the strong signals match alone and a
// near title needs a shared author too.
import { describe, expect, it } from "vitest";
import type { AdminBotPaperRecord } from "../../contracts/actions.js";
import type { AdminBotPaperSlotRecord } from "../../contracts/paper-slots.js";
import { likelyDuplicatePapers, type DuplicateCandidate } from "./duplicate-papers.js";

function paper(
  id: string,
  title: string,
  options: { authors?: string[]; created?: string; artifacts?: Record<string, string> } = {},
): AdminBotPaperRecord {
  return {
    id,
    title,
    authors: options.authors ?? ["Dana Example"],
    created_at: options.created ?? "2026-01-01T00:00:00.000Z",
    ...(options.artifacts ? { artifacts: options.artifacts } : {}),
  } as unknown as AdminBotPaperRecord;
}

function slot(paperId: string, url: string): AdminBotPaperSlotRecord {
  return { paper_id: paperId, slot: "arxiv", status: "provided", url } as AdminBotPaperSlotRecord;
}

function only(...papers: AdminBotPaperRecord[]): DuplicateCandidate[] {
  return papers.map((entry) => ({ paper: entry, slots: [] }));
}

describe("likelyDuplicatePapers", () => {
  it("pairs the same title, case and punctuation aside, keeping the older record", () => {
    const pairs = likelyDuplicatePapers(
      only(
        paper("p-new", "Measuring Evaluation Awareness!", { created: "2026-03-01T00:00:00.000Z" }),
        paper("p-old", "measuring evaluation awareness", { created: "2026-02-01T00:00:00.000Z" }),
      ),
    );
    expect(pairs).toEqual([{ survivor_id: "p-old", duplicate_id: "p-new", reason: "same_title" }]);
  });

  it("pairs one arXiv preprint across versions, whatever the titles say", () => {
    const pairs = likelyDuplicatePapers([
      {
        paper: paper("p-a", "Working title"),
        slots: [slot("p-a", "https://arxiv.org/abs/2601.00001v1")],
      },
      {
        paper: paper("p-b", "Final camera-ready title", {
          created: "2026-02-01T00:00:00.000Z",
          artifacts: { arxiv: "https://arxiv.org/pdf/2601.00001v3" },
        }),
        slots: [],
      },
    ]);
    expect(pairs).toEqual([{ survivor_id: "p-a", duplicate_id: "p-b", reason: "same_arxiv" }]);
  });

  it("pairs one OpenReview forum", () => {
    const pairs = likelyDuplicatePapers([
      {
        paper: paper("p-a", "One"),
        slots: [slot("p-a", "https://openreview.net/forum?id=AbCdEf123")],
      },
      {
        paper: paper("p-b", "Two", { created: "2026-02-01T00:00:00.000Z" }),
        slots: [slot("p-b", "https://openreview.net/pdf?id=AbCdEf123")],
      },
    ]);
    expect(pairs).toEqual([{ survivor_id: "p-a", duplicate_id: "p-b", reason: "same_forum" }]);
  });

  it("pairs a near-identical title only when the two share an author", () => {
    const older = paper("p-a", "Steering Language Models Toward Honest Reasoning Traces", {
      authors: ["Example, Dana", "Lee Sample"],
    });
    const shared = paper("p-b", "Steering Large Language Models Toward Honest Reasoning Traces", {
      authors: ["Dana Example"],
      created: "2026-02-01T00:00:00.000Z",
    });
    const stranger = paper("p-c", "Steering Large Language Models Toward Honest Reasoning Traces", {
      authors: ["Pat Other"],
      created: "2026-03-01T00:00:00.000Z",
    });
    expect(likelyDuplicatePapers(only(older, shared))).toEqual([
      { survivor_id: "p-a", duplicate_id: "p-b", reason: "similar_title" },
    ]);
    expect(likelyDuplicatePapers(only(older, stranger))).toEqual([]);
  });

  it("does not pair two lab papers in one line of work", () => {
    const pairs = likelyDuplicatePapers(
      only(
        paper("p-a", "Evaluation Awareness in Large Language Models"),
        paper("p-b", "Sandbagging Detection in Large Language Models", {
          created: "2026-02-01T00:00:00.000Z",
        }),
        paper("p-c", "Survey", { created: "2026-03-01T00:00:00.000Z" }),
        paper("p-d", "Surveys", { created: "2026-04-01T00:00:00.000Z" }),
      ),
    );
    expect(pairs).toEqual([]);
  });

  it("names a record a duplicate once, of the oldest record it matches", () => {
    const pairs = likelyDuplicatePapers(
      only(
        paper("p-3", "Same Title", { created: "2026-03-01T00:00:00.000Z" }),
        paper("p-1", "Same Title", { created: "2026-01-01T00:00:00.000Z" }),
        paper("p-2", "Same Title", { created: "2026-02-01T00:00:00.000Z" }),
      ),
    );
    expect(pairs).toEqual([
      { survivor_id: "p-1", duplicate_id: "p-2", reason: "same_title" },
      { survivor_id: "p-1", duplicate_id: "p-3", reason: "same_title" },
    ]);
  });
});
