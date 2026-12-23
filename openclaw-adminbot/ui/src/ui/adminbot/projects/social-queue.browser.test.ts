import "../../../styles.css";
import { expect, it } from "vitest";
import { page } from "vitest/browser";
import { drawOverview, drawPage, emptyCycle, paper, overviewRow } from "./projects.test-helpers.ts";

it("keeps controls usable on mobile and desktop", async () => {
  for (const width of [375, 1280]) {
    await page.viewport(width, 800);
    const { container, saved } = drawPage({ tab: "social", slots: { p1: emptyCycle() } });
    const input = container.querySelector<HTMLInputElement>("form input[type=url]")!;
    input.value = "https://example.org/doc";
    input.form!.requestSubmit();
    expect(saved[0]?.twitterDraftUrl).toBe(input.value);
    expect(input.form!.scrollWidth).toBeLessThanOrEqual(input.form!.clientWidth + 1);
    const view = drawOverview({
      papers: [paper({ artifacts: { twitter_draft_url: input.value } })],
      overview: [overviewRow({ social_queue: [{ platform: "linkedin", status: "circulated" }] })],
    });
    const queue = view.container.querySelector<HTMLDetailsElement>('[data-testid="social-queue"]')!;
    queue.open = true;
    expect(queue.textContent).toContain("Awaiting sign-off");
    expect(queue.scrollWidth).toBeLessThanOrEqual(queue.clientWidth + 1);
  }
});
