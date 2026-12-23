import { expect, it } from "vitest";
import { drawOverview, drawPage, emptyCycle, paper, overviewRow } from "./projects.test-helpers.ts";
import { postingHint } from "./social-queue.ts";
it("submits only the selected review link without creating an approval", () => {
  const { container, saved } = drawPage({ tab: "social", slots: { p1: emptyCycle() } });
  const input = container.querySelector<HTMLInputElement>("form input[type=url]")!;
  input.value = "https://example.org/draft";
  input.form!.dispatchEvent(new Event("submit", { cancelable: true }));
  expect(saved).toMatchObject([{ id: "p1", twitterDraftUrl: input.value }]);
  expect(saved[0]).not.toHaveProperty("linkedinDraftUrl");
});
it("groups proofreading and posting under one paper, with a safe link and first author", () => {
  const { container } = drawOverview({
    papers: [
      paper({
        artifacts: {
          twitter_draft_url: "javascript:alert(1)",
          linkedin_draft_url: "https://example.org/doc",
        },
      }),
    ],
    overview: [
      overviewRow({ social_queue: [{ platform: "x", stage: "acceptance", status: "finalized" }] }),
    ],
  });
  const queue = container.querySelector('[data-testid="social-queue"]')!;
  expect(queue.querySelectorAll("li")).toHaveLength(1);
  expect(queue.textContent).toContain("Ada Lovelace");
  expect(queue.textContent).toContain("Proofread LinkedIn");
  expect(queue.querySelector("a")?.getAttribute("href")).toBe("/my-work/p1/social");
  expect(queue.querySelector('a[href^="javascript:"]')).toBeNull();
});
it("omits closed papers and empty queues", () => {
  const { container } = drawOverview({
    papers: [paper({ artifacts: { twitter_draft_url: "https://example.org/doc" } })],
    overview: [overviewRow({ closed: true })],
  });
  expect(container.querySelector('[data-testid="social-queue"]')).toBeNull();
});
it("suggests a poster per platform without assuming missing counts or double posting", () => {
  const p = paper({
    authors: ["Ada", "Bob"],
    author_links: [
      { name: "Ada", member_id: "a" },
      { name: "Bob", member_id: "b" },
    ],
  });
  const roster = new Map([
    ["a", { twitter_followers: 3, linkedin_followers: 5 }],
    ["b", { twitter_followers: 6, linkedin_followers: 3 }],
  ]);
  expect(postingHint(p, "x", roster)).toBe("Suggested poster: Bob. Ada reposts.");
  expect(postingHint(p, "linkedin", roster)).toBe("Suggested poster: Ada.");
  roster.delete("a");
  expect(postingHint(p, "x", roster)).toContain("Confirm");
});
