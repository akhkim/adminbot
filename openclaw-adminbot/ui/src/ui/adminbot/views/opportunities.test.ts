/* @vitest-environment jsdom */

import { render } from "lit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetSessionReads } from "../auth/read-cache.ts";
import {
  OPPORTUNITIES,
  type AdminBotOpportunityView,
  type Opportunity,
} from "../data/opportunities-data.ts";
import { PHD_PROGRAMS } from "../data/opportunities-phd-programs.ts";
import {
  OPPORTUNITY_PAGE_SIZE,
  categoryCount,
  opportunityRows,
  renderOpportunities,
  searchRows,
  type BoardEntry,
} from "./opportunities.ts";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-08-04T12:00:00Z"));
  // The board reads the service on connect. A test that serves nothing must still not reach the
  // real network: a read left pending there is shared with the next test's read of the same URL.
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ opportunities: [] }), { status: 200 })),
  );
});

afterEach(() => {
  servedNames = [];
  document.body.innerHTML = "";
  // A clicked type tab writes itself into the address; the next test starts on All.
  history.replaceState(null, "", location.pathname);
  forgetSessionReads();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

let servedNames: string[] = [];

type ViewElement = HTMLElement & { updateComplete?: Promise<unknown> };

/** Presses "Show more" until every row is drawn. */
async function showAll(container: HTMLElement): Promise<void> {
  const element = container.querySelector<ViewElement>("adminbot-opportunities-view");
  let more = container.querySelector<HTMLButtonElement>('[data-testid="opp-show-more"]');
  while (more) {
    more.click();
    await element?.updateComplete;
    more = container.querySelector<HTMLButtonElement>('[data-testid="opp-show-more"]');
  }
}

/**
 * Renders the board and waits for the service's entries. Every row is drawn unless `paged`, so
 * the tests below can find any program; the paging itself has its own tests.
 */
async function renderView(
  options: Parameters<typeof renderOpportunities>[0] = {},
  { paged = false }: { paged?: boolean } = {},
): Promise<HTMLElement> {
  const container = document.createElement("div");
  document.body.append(container);
  render(renderOpportunities(options), container);
  const element = container.querySelector<ViewElement>("adminbot-opportunities-view");
  await element?.updateComplete;
  await vi.waitFor(async () => {
    if (!paged) {
      await showAll(container);
    }
    for (const name of servedNames) expect(container.textContent).toContain(name);
  });
  await element?.updateComplete;
  return container;
}

const tabs = (container: HTMLElement) => [
  ...container.querySelectorAll<HTMLAnchorElement>('[data-testid="opp-views"] [role="tab"]'),
];

const FIXTURE: Opportunity[] = [
  {
    id: "late",
    name: "Later Grant",
    category: "grants_awards",
    deadline_aoe: "2026-12-01 23:59:59",
  },
  { id: "tba_b", name: "B Program", category: "rising_stars", deadline_aoe: "" },
  {
    id: "soon",
    name: "Soon Internship",
    category: "internship",
    deadline_aoe: "2026-09-01 23:59:59",
  },
  { id: "tba_a", name: "A Program", category: "rising_stars", deadline_aoe: "" },
];

describe("opportunityRows", () => {
  it("sorts dated entries ascending and puts undated ones last", () => {
    const ids = opportunityRows("all", FIXTURE).map((row) => row.item.id);
    expect(ids).toEqual(["soon", "late", "tba_a", "tba_b"]);
  });

  it("orders undated entries by name so the list is stable", () => {
    const undated = opportunityRows("rising_stars", FIXTURE).map((row) => row.item.name);
    expect(undated).toEqual(["A Program", "B Program"]);
  });

  // Most PhD programs share a name, so the host is what tells two rows apart.
  it("orders undated entries by host first, then by name", () => {
    const programs: Opportunity[] = [
      { id: "z", name: "PhD in CS", org: "Zurich", category: "phd", deadline_aoe: "" },
      { id: "a2", name: "PhD in Robotics", org: "Austin", category: "phd", deadline_aoe: "" },
      { id: "a1", name: "PhD in CS", org: "Austin", category: "phd", deadline_aoe: "" },
    ];
    expect(opportunityRows("phd", programs).map((row) => row.item.id)).toEqual(["a1", "a2", "z"]);
  });

  it("filters to a single category", () => {
    const rows = opportunityRows("internship", FIXTURE);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.item.id).toBe("soon");
  });

  it("searches name and host, ignoring case", () => {
    const programs: Opportunity[] = [
      { id: "s", name: "PhD in CS", org: "Stanford University", category: "phd", deadline_aoe: "" },
      { id: "m", name: "PhD in EECS", org: "MIT", category: "phd", deadline_aoe: "" },
    ];
    const rows = opportunityRows("phd", programs);
    expect(searchRows(rows, " stanford ").map((row) => row.item.id)).toEqual(["s"]);
    expect(searchRows(rows, "eecs").map((row) => row.item.id)).toEqual(["m"]);
    expect(searchRows(rows, "")).toHaveLength(2);
  });

  it("counts per category and in total", () => {
    expect(categoryCount("all", FIXTURE)).toBe(4);
    expect(categoryCount("rising_stars", FIXTURE)).toBe(2);
    expect(categoryCount("phd", FIXTURE)).toBe(0);
  });
});

describe("renderOpportunities", () => {
  it("renders All plus a tab per category that has entries, on the shared tab bar", async () => {
    const container = await renderView();
    const labels = tabs(container).map((tab) => (tab.textContent ?? "").trim());
    expect(labels[0]).toBe("All");
    expect(labels).toContain("Rising Stars");
    // The bundled data has no internships, so that tab is left out rather than shown at zero.
    expect(labels).not.toContain("Internships");
  });

  it("starts on the type the address names", async () => {
    history.replaceState(null, "", `${location.pathname}#rising_stars`);
    const container = await renderView();
    const active = tabs(container).find((tab) => tab.getAttribute("aria-selected") === "true");
    expect(active?.textContent?.trim()).toBe("Rising Stars");
    expect(container.textContent ?? "").not.toContain("Stanford University");
  });

  it("keeps who a program is for behind a closed More on its row", async () => {
    const container = await renderView();
    const row = [...container.querySelectorAll(".opp-row")].find((entry) =>
      entry.textContent?.includes("Rising Stars in EECS"),
    );
    const more = row?.querySelector<HTMLDetailsElement>('[data-testid="opp-more"]');
    expect(more?.open).toBe(false);
    expect(more?.querySelector("summary")?.textContent?.trim()).toBe("More");
    expect(more?.querySelector(".opp-elig")?.textContent).toContain("gender minorities");
  });

  it("draws the first page only, and Show more adds the next and moves focus there", async () => {
    const container = await renderView({}, { paged: true });
    const element = container.querySelector<ViewElement>("adminbot-opportunities-view");
    expect(container.querySelectorAll(".opp-row")).toHaveLength(OPPORTUNITY_PAGE_SIZE);

    container.querySelector<HTMLButtonElement>('[data-testid="opp-show-more"]')?.click();
    await element?.updateComplete;
    await element?.updateComplete;
    const rows = container.querySelectorAll<HTMLElement>(".opp-row");
    expect(rows).toHaveLength(OPPORTUNITY_PAGE_SIZE * 2);
    expect(document.activeElement).toBe(rows[OPPORTUNITY_PAGE_SIZE]);

    await showAll(container);
    expect(container.querySelectorAll(".opp-row")).toHaveLength(OPPORTUNITIES.length);
    expect(container.querySelector('[data-testid="opp-show-more"]')).toBeNull();
  });

  it("finds a program past the first page by searching", async () => {
    const container = await renderView({}, { paged: true });
    const element = container.querySelector<ViewElement>("adminbot-opportunities-view");
    const search = container.querySelector<HTMLInputElement>('[data-testid="opp-search"]')!;
    search.value = "stanford";
    search.dispatchEvent(new Event("input"));
    await element?.updateComplete;
    const orgs = [...container.querySelectorAll(".opp-org")].map((org) => org.textContent);
    expect(orgs.length).toBeGreaterThan(0);
    expect(orgs.every((org) => org?.includes("Stanford"))).toBe(true);

    search.value = "zzzz no such program";
    search.dispatchEvent(new Event("input"));
    await element?.updateComplete;
    expect(container.querySelector(".opp-row")).toBeNull();
    expect(container.textContent).toContain("No match.");
  });

  it("shows the bundled Rising Stars programs with eligibility quoted", async () => {
    const container = await renderView();
    const text = container.textContent ?? "";
    expect(text).toContain("Rising Stars in EECS");
    expect(text).toContain("underrepresented");
  });

  // The whole point of the undated state: an unannounced cycle must never render as a date.
  it("renders undated entries as Deadline TBA and never as a countdown", async () => {
    const container = await renderView();
    const rows = [...container.querySelectorAll(".opp-row")];
    expect(rows.length).toBeGreaterThan(0);
    const tba = rows.filter((row) =>
      (row.querySelector(".opp-date")?.textContent ?? "").includes("Deadline TBA"),
    );
    expect(tba.length).toBeGreaterThan(0);
    for (const row of tba) {
      expect(row.querySelector(".opp-rel")).toBeNull();
    }
  });

  it("switches the visible rows when a tab is clicked", async () => {
    const container = await renderView();
    const view = container.querySelector<ViewElement>("adminbot-opportunities-view")!;
    const phdTab = tabs(container).find((tab) => (tab.textContent ?? "").includes("PhD"))!;
    phdTab.click();
    await view.updateComplete;
    await showAll(container);
    expect(phdTab.getAttribute("aria-selected")).toBe("true");
    expect(location.hash).toBe("#phd");
    expect(container.textContent ?? "").toContain("Stanford University");
    expect(container.textContent ?? "").not.toContain("Rising Stars in EECS");
  });
});

// Imported once from the lab's spreadsheet; these hold the shape the board and the letter
// pre-fill rely on, so a hand edit later cannot quietly break either.
describe("the bundled PhD programs", () => {
  it("are all PhD entries with a host, a program page, and an application window", () => {
    expect(PHD_PROGRAMS.length).toBe(156);
    for (const program of PHD_PROGRAMS) {
      expect(program.category).toBe("phd");
      expect(program.org?.trim()).toBeTruthy();
      expect(program.link).toMatch(/^https?:\/\//u);
      expect(program.application_window?.trim()).toBeTruthy();
      // A dated entry must parse as an AoE wall clock; "" stays "Deadline TBA".
      expect(program.deadline_aoe).toMatch(/^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})?$/u);
    }
  });

  it("give every bundled entry its own id", () => {
    const ids = OPPORTUNITIES.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("list each program page once", () => {
    const links = PHD_PROGRAMS.map((program) => program.link?.replace(/\/+$/u, ""));
    expect(new Set(links).size).toBe(links.length);
  });
});

// The board is a public tab, so who gets a control matters as much as what the control does. The
// service re-checks all of it; these cover the half a visitor can see.
describe("who may contribute", () => {
  const SESSION_KEY = "openclaw.adminbot.session.v1";

  afterEach(() => {
    window.localStorage.clear();
    vi.unstubAllGlobals();
  });

  function signIn(): void {
    window.localStorage.setItem(
      SESSION_KEY,
      JSON.stringify({ sessionToken: "tok", expiresAt: "2099-01-01T00:00:00.000Z" }),
    );
  }

  function serveContributed(entries: AdminBotOpportunityView[]): void {
    servedNames = entries.map((entry) => entry.name);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ opportunities: entries }), { status: 200 })),
    );
  }

  const contributed = (
    overrides: Partial<AdminBotOpportunityView> = {},
  ): AdminBotOpportunityView => ({
    id: "opp_1",
    name: "Member Find",
    category: "internship",
    deadline_aoe: "",
    status: "approved",
    created_at: "2026-08-01T00:00:00.000Z",
    updated_at: "2026-08-01T00:00:00.000Z",
    ...overrides,
  });

  it("gives a signed-out visitor no add, edit or delete control", async () => {
    serveContributed([contributed()]);
    const container = await renderView();

    expect(container.textContent ?? "").toContain("Member Find");
    expect(container.querySelector(".opp-fab")).toBeNull();
    expect(container.querySelector(".opp-actions")).toBeNull();
  });

  it("gives a signed-in member the add control and row actions", async () => {
    signIn();
    serveContributed([contributed()]);
    const container = await renderView();

    expect(container.querySelector(".opp-fab")).not.toBeNull();
    expect(container.querySelector(".opp-actions")).not.toBeNull();
  });

  describe("requesting a letter", () => {
    const button = (container: HTMLElement, name: string) =>
      [...container.querySelectorAll<HTMLElement>(".opp-row")]
        .find((row) => row.querySelector(".opp-name")?.textContent?.includes(name))
        ?.querySelector<HTMLButtonElement>('[data-testid="opp-request-letter"]') ?? null;

    it("offers a member a button per program that hands the entry over", async () => {
      signIn();
      serveContributed([contributed()]);
      const asked: BoardEntry[] = [];
      const container = await renderView({ onRequestLetter: (entry) => asked.push(entry) });

      const stanford = [...container.querySelectorAll<HTMLElement>(".opp-row")].find((row) =>
        row.querySelector(".opp-org")?.textContent?.includes("Stanford University"),
      );
      stanford?.querySelector<HTMLButtonElement>('[data-testid="opp-request-letter"]')?.click();
      button(container, "Member Find")?.click();

      expect(asked.map((entry) => entry.org ?? entry.name)).toEqual([
        "Stanford University",
        "Member Find",
      ]);
    });

    it("shows no button where the app gives no way to the letters tab", async () => {
      signIn();
      serveContributed([contributed()]);
      const container = await renderView();
      expect(container.querySelector('[data-testid="opp-request-letter"]')).toBeNull();
    });

    it("shows no button to a signed-out visitor", async () => {
      serveContributed([contributed()]);
      const container = await renderView({ onRequestLetter: () => {} });
      expect(container.querySelector('[data-testid="opp-request-letter"]')).toBeNull();
    });

    it("does not offer it on an entry still awaiting review", async () => {
      signIn();
      serveContributed([contributed({ status: "pending" })]);
      const container = await renderView({ onRequestLetter: () => {} });
      expect(button(container, "Member Find")).toBeNull();
    });
  });

  it("marks an entry still waiting on review, and never a bundled one", async () => {
    signIn();
    serveContributed([contributed({ status: "pending" })]);
    const container = await renderView();

    expect(container.querySelector(".opp-pending-tag")).not.toBeNull();
    // The bundled snapshot has no review state and must not grow one.
    const bundledRows = [...container.querySelectorAll(".opp-row")].filter(
      (row) => !row.textContent?.includes("Member Find"),
    );
    for (const row of bundledRows) {
      expect(row.querySelector(".opp-member-tag")).toBeNull();
      expect(row.querySelector(".opp-actions")).toBeNull();
    }
  });

  // The refresh sweep reads each entry's own page and files what it found. It never writes the
  // board: these programs are annual and their pages are edited in place, so last year's date and
  // next year's look identical until a person reads the quote.
  describe("a date the refresh sweep proposed", () => {
    const swept = () =>
      contributed({
        deadline_aoe: "2026-10-20 23:59:59",
        proposed_deadline: {
          deadline_aoe: "2027-10-15 23:59:59",
          source_url: "https://risingstars.example.edu/2027",
          evidence: "Application deadline: October 15, 2027 (11:59pm AoE).",
          found_at: "2026-09-04T10:00:00.000Z",
        },
      });

    it("shows the date, the page it came from and the line it was read out of", async () => {
      signIn();
      serveContributed([swept()]);
      const container = await renderView();

      const proposal = container.querySelector('[data-testid="opp-proposal"]');
      expect(proposal?.textContent).toContain("2027-10-15");
      expect(proposal?.textContent).toContain("October 15, 2027");
      expect(proposal?.querySelector("a")?.getAttribute("href")).toBe(
        "https://risingstars.example.edu/2027",
      );
    });

    // Until somebody accepts it, the board still says what it said. The proposal sits inside the
    // row, so this asks the date element rather than the row's text.
    it("leaves the published deadline alone", async () => {
      signIn();
      serveContributed([swept()]);
      const container = await renderView();

      const row = [...container.querySelectorAll(".opp-row")].find((entry) =>
        entry.textContent?.includes("Member Find"),
      );
      expect(row?.querySelector(".opp-when")?.textContent).toContain("Oct 20, 2026");
      expect(row?.querySelector(".opp-when")?.textContent).not.toContain("2027");
    });

    it("offers both answers", async () => {
      signIn();
      serveContributed([swept()]);
      const container = await renderView();

      expect(container.querySelector('[data-testid="opp-proposal-accept"]')).not.toBeNull();
      expect(container.querySelector('[data-testid="opp-proposal-dismiss"]')).not.toBeNull();
    });

    it("shows nothing when the sweep has found nothing", async () => {
      signIn();
      serveContributed([contributed()]);
      const container = await renderView();

      expect(container.querySelector('[data-testid="opp-proposal"]')).toBeNull();
    });
  });

  // A candidate nobody asked for is a claim about somebody else's page, so the reviewer gets the
  // line it was read out of and a link to check it before approving anything.
  describe("an entry the sweep found", () => {
    const discovered = () =>
      contributed({
        status: "pending",
        discovered: {
          feed: "web",
          source_url: "https://cra.org/cra-wp/grad-cohort-workshops/",
          evidence: "Application deadline: October 15, 2027.",
          found_at: "2026-09-05T00:00:00.000Z",
        },
      });

    it("says it was found rather than submitted, and shows the evidence", async () => {
      signIn();
      serveContributed([discovered()]);
      const container = await renderView();

      const banner = container.querySelector('[data-testid="opp-discovered"]');
      expect(banner?.textContent).toContain("not submitted by a member");
      expect(banner?.textContent).toContain("October 15, 2027");
      expect(banner?.querySelector("a")?.getAttribute("href")).toBe(
        "https://cra.org/cra-wp/grad-cohort-workshops/",
      );
    });

    // It is still an ordinary pending entry: the sweep files, an admin publishes.
    it("waits on the same approval a member's submission waits on", async () => {
      signIn();
      serveContributed([discovered()]);
      const container = await renderView();

      expect(container.querySelector(".opp-pending-tag")).not.toBeNull();
      expect(container.querySelector(".opp-decide")).not.toBeNull();
    });

    it("says nothing about provenance for an entry a member submitted", async () => {
      signIn();
      serveContributed([contributed({ status: "pending" })]);
      const container = await renderView();

      expect(container.querySelector('[data-testid="opp-discovered"]')).toBeNull();
    });
  });

  it("still shows the bundled half when the service cannot be reached", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline");
      }),
    );
    const container = await renderView();

    expect(container.querySelectorAll(".opp-row").length).toBeGreaterThan(0);
  });
});
