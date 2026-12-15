/* @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import type {
  AdminBotPosterPrintBatchView,
  AdminBotPosterPrintOverview,
} from "../../../../../extensions/adminbot/src/contracts/poster-printing.ts";
import "./poster-print.ts";

function batch(i: number, deadline_on?: string): AdminBotPosterPrintBatchView {
  return {
    conference_key: `conf${i}:2027`,
    group_key: `conf${i}:2027`,
    multi_site: false,
    label: `Conf ${i} 2027`,
    deadline_on,
    deadline_source: deadline_on ? "set" : "none",
    status: deadline_on ? "collecting" : "no_deadline",
    papers: [],
    counts: { unanswered: 0, missing_file: 0, ready: 0, self_print: 0, no_poster: 0 },
  };
}

async function mount(batches: AdminBotPosterPrintBatchView[]) {
  const el = document.createElement("adminbot-poster-print-batches") as HTMLElement & {
    overview?: AdminBotPosterPrintOverview;
    updateComplete: Promise<unknown>;
  };
  document.body.append(el);
  // The first update loads (and so clears) the overview; set it once that has run.
  await el.updateComplete;
  el.overview = { batches, can_manage: false, printable: [] } as AdminBotPosterPrintOverview;
  await el.updateComplete;
  return el;
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("poster print batches", () => {
  it("shows the dated batches and folds the undated rest under one count", async () => {
    const batches = [
      ...Array.from({ length: 7 }, (_, i) => batch(i, `2027-0${(i % 9) + 1}-01`)),
      ...Array.from({ length: 20 }, (_, i) => batch(10 + i)),
    ];
    const el = await mount(batches);
    const fold = el.querySelector<HTMLDetailsElement>('[data-testid="poster-batches-later"]');
    expect(fold?.open).toBe(false);
    expect(fold?.querySelector("summary")?.textContent).toContain("20 more conferences");
    expect(el.querySelectorAll(":scope > section > .poster-batch")).toHaveLength(7);
    expect(fold?.querySelectorAll(".poster-batch")).toHaveLength(20);
  });

  it("keeps five in view when none has a deadline, and no fold for a short list", async () => {
    let el = await mount(Array.from({ length: 8 }, (_, i) => batch(i)));
    expect(el.querySelectorAll(":scope > section > .poster-batch")).toHaveLength(5);
    expect(el.querySelector("summary")?.textContent).toContain("3 more conferences");
    document.body.replaceChildren();
    el = await mount([batch(1), batch(2)]);
    expect(el.querySelector('[data-testid="poster-batches-later"]')).toBeNull();
  });
});
