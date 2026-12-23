import { expect, it } from "vitest";
import { socialQueueSummary } from "./social-queue.js";
const draft = {
  id: "d",
  paper_id: "p",
  platform: "x",
  body: "private",
  generated_at: "2026-01-02T00:00:00Z",
  status: "approved",
} as const;
const final = {
  paper_id: "p",
  slot: "social_final",
  status: "provided",
  provided_at: "2026-01-03T00:00:00Z",
} as const;
it("keeps review stages separate without exposing copy", () => {
  expect(
    socialQueueSummary(
      [final],
      [
        draft,
        { ...draft, status: "superseded" },
        { ...draft, status: "circulated", x_thread: { stage: "acceptance", posts: [] } },
      ],
    ),
  ).toEqual([
    { platform: "x", status: "finalized" },
    { platform: "x", stage: "acceptance", status: "circulated" },
  ]);
});
it("does not reuse a prior post or finalization for a new draft", () => {
  expect(socialQueueSummary([final, { ...final, slot: "x_post" }], [draft])).toEqual([]);
  expect(
    socialQueueSummary(
      [final, { ...final, slot: "x_post" }],
      [{ ...draft, generated_at: "2026-02-01T00:00:00Z" }],
    )[0].status,
  ).toBe("approved");
});
it("includes link-only submissions without sharing the URL", () => {
  expect(
    socialQueueSummary([], [], {
      twitter_draft_url: "https://example.org/private",
      linkedin_draft_url: "javascript:alert(1)",
    }),
  ).toEqual([{ platform: "x", status: "proofread" }]);
});
