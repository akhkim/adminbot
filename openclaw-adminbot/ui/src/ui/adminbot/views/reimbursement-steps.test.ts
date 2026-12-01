import { afterEach, expect, it, vi } from "vitest";
import type {
  ReimbursementClaim,
  ReimbursementClaimView,
  ReimbursementStepsOverview,
} from "../../../../../extensions/adminbot/src/contracts/reimbursement-steps.js";
import { buildReimbursementEmailDraft } from "../../../../../extensions/adminbot/src/workflows/reimbursements/gmail-draft.js";
import {
  evaluateClaim,
  newReimbursementClaim,
} from "../../../../../extensions/adminbot/src/workflows/reimbursements/steps.js";
import { funnelDrops } from "./reimbursement-library.ts";
import { orderedItems, ReimbursementStepsView, visibleQuestions } from "./reimbursement-steps.ts";

const NOW = new Date("2026-12-01T12:00:00Z");

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function claimView(
  change: Partial<ReimbursementClaim> = {},
  financeEmail = "",
): ReimbursementClaimView {
  const claim = {
    ...newReimbursementClaim({
      id: "rc_synthetic",
      memberId: "m-ada",
      now: NOW,
      fields: { claimant_name: "Ada Synthetic", claimant_email: "ada@example.invalid" },
    }),
    ...change,
  };
  const evaluations = evaluateClaim(claim, { now: NOW, returnReasons: [] });
  return {
    claim,
    evaluations,
    examples: [],
    draft: buildReimbursementEmailDraft({ claim, evaluations, financeEmail }),
    justifications: [],
  };
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

type Handler = (method: string, path: string, body: unknown) => Response;

async function mount(handler: Handler) {
  const calls: Array<{ method: string; path: string; body: unknown }> = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ method, path: url.pathname, body });
    return handler(method, url.pathname, body);
  });
  vi.stubGlobal("fetch", fetchMock);
  const el = new ReimbursementStepsView();
  el.baseUrl = "http://localhost:8765/";
  el.sessionToken = "synthetic";
  document.body.append(el);
  await el.updateComplete;
  await vi.waitFor(() => expect(el.shadowRoot!.querySelector(".skeleton")).toBeNull());
  await el.updateComplete;
  return { el, calls, root: el.shadowRoot! };
}

const EMPTY: ReimbursementStepsOverview = { claims: [], finance_email_set: false, admin: false };

it("offers to start a claim, then opens it on the first step", async () => {
  const { el, calls, root } = await mount((method, path) => {
    if (method === "GET" && path === "/reimbursement-claims") {
      return json(EMPTY);
    }
    if (method === "POST" && path === "/reimbursement-claims") {
      return json(claimView(), 201);
    }
    return json({ error: { message: "unexpected" } }, 500);
  });
  expect(root.querySelector("[data-testid=reimbursement-empty]")?.textContent).toContain(
    "No claims yet",
  );
  expect(root.querySelector("adminbot-reimbursement-library")).toBeNull();

  (root.querySelector("[data-testid=reimbursement-start]") as HTMLButtonElement).click();
  await vi.waitFor(() =>
    expect(root.querySelector("[data-testid=reimbursement-step-title]")?.textContent).toBe(
      "Who is paying",
    ),
  );
  await el.updateComplete;
  expect(calls.map((call) => `${call.method} ${call.path}`)).toContain(
    "POST /reimbursement-claims",
  );
  // No Back on the first step, and the funder check is listed as open.
  expect(
    [...root.querySelectorAll("button")].some((button) => button.textContent?.trim() === "Back"),
  ).toBe(false);
  expect(root.querySelector("[data-testid=reimbursement-checks] li.open")).not.toBeNull();
});

it("keeps the step and says why when 'Is this correct?' is refused", async () => {
  const view = claimView();
  const { el, root } = await mount((method, path) => {
    if (method === "GET" && path === "/reimbursement-claims") {
      return json({
        ...EMPTY,
        claims: [
          {
            id: view.claim.id,
            title: "Untitled claim",
            current_step: "funder",
            confirmed_steps: 0,
            updated_at: NOW.toISOString(),
          },
        ],
      });
    }
    if (method === "GET" && path === `/reimbursement-claims/${view.claim.id}`) {
      return json(view);
    }
    if (method === "POST" && path.endsWith("/steps/funder/confirm")) {
      return json({ confirmed: false, view });
    }
    return json({ error: { message: "unexpected" } }, 500);
  });
  (root.querySelector("[data-testid=reimbursement-claims] button") as HTMLButtonElement).click();
  await vi.waitFor(() =>
    expect(root.querySelector("[data-testid=reimbursement-confirm]")).not.toBeNull(),
  );
  (root.querySelector("[data-testid=reimbursement-confirm]") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(root.querySelector(".error")?.textContent).toContain("still need"));
  await el.updateComplete;
  expect(root.querySelector("[data-testid=reimbursement-step-title]")?.textContent).toBe(
    "Who is paying",
  );
});

it("saves a funder choice as a partial PUT and redraws from the answer", async () => {
  const view = claimView();
  const chosen = claimView({ funder: "DCS" });
  const { el, calls, root } = await mount((method, path) => {
    if (method === "GET" && path === "/reimbursement-claims") {
      return json({
        ...EMPTY,
        claims: [
          {
            id: view.claim.id,
            title: "Untitled claim",
            current_step: "funder",
            confirmed_steps: 0,
            updated_at: NOW.toISOString(),
          },
        ],
      });
    }
    if (method === "GET") {
      return json(view);
    }
    if (method === "PUT") {
      return json(chosen);
    }
    return json({ error: { message: "unexpected" } }, 500);
  });
  (root.querySelector("[data-testid=reimbursement-claims] button") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(root.querySelector(".segmented button")).not.toBeNull());
  (root.querySelector(".segmented button") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(calls.some((call) => call.method === "PUT")).toBe(true));
  expect(calls.find((call) => call.method === "PUT")?.body).toEqual({ funder: "DCS" });
  await vi.waitFor(() =>
    expect(root.querySelector('.segmented button[aria-pressed="true"]')).not.toBeNull(),
  );
  await el.updateComplete;
});

it("opens the Gmail draft, records it, and warns when no finance address is set", async () => {
  const view = claimView({ current_step: "review" });
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  const { calls, root } = await mount((method, path) => {
    if (method === "GET" && path === "/reimbursement-claims") {
      return json({
        ...EMPTY,
        claims: [
          {
            id: view.claim.id,
            title: "Trip",
            current_step: "review",
            confirmed_steps: 8,
            updated_at: NOW.toISOString(),
          },
        ],
      });
    }
    if (method === "GET") {
      return json(view);
    }
    if (method === "POST" && path.endsWith("/draft-opened")) {
      return json({ recorded: true });
    }
    return json({ error: { message: "unexpected" } }, 500);
  });
  (root.querySelector("[data-testid=reimbursement-claims] button") as HTMLButtonElement).click();
  await vi.waitFor(() =>
    expect(root.querySelector("[data-testid=reimbursement-open-gmail]")).not.toBeNull(),
  );
  expect(root.textContent).toContain("No finance address is set yet");
  (root.querySelector("[data-testid=reimbursement-open-gmail]") as HTMLButtonElement).click();
  expect(open).toHaveBeenCalledWith(view.draft.gmail_url, "_blank", "noopener");
  await vi.waitFor(() =>
    expect(
      calls.some((call) => call.path.endsWith("/draft-opened") && call.method === "POST"),
    ).toBe(true),
  );
});

it("shows the setup section to admins only", async () => {
  const { root } = await mount((_method, path) => {
    if (path === "/reimbursement-claims") {
      return json({ ...EMPTY, admin: true });
    }
    if (path === "/reimbursement-usage") {
      return json({
        members: [],
        funnel: [],
        claims_started: 0,
        claims_finished: 0,
        drafts_opened: 0,
      });
    }
    return json({ examples: [], return_reasons: [], config: { finance_email: "" } });
  });
  await vi.waitFor(() =>
    expect(root.querySelector("adminbot-reimbursement-library")).not.toBeNull(),
  );
  const library = root.querySelector("adminbot-reimbursement-library") as HTMLElement & {
    updateComplete: Promise<unknown>;
  };
  await vi.waitFor(() =>
    expect(library.shadowRoot?.querySelector("[data-testid=reimbursement-usage]")).not.toBeNull(),
  );
});

it("asks hotel questions only of claims with a hotel, and lists open checks first", () => {
  const withoutHotel = claimView();
  const hotelQuestions = (expenses: ReimbursementClaim["expenses"]) =>
    visibleQuestions("hotel", expenses).map((question) => question.flag);
  const hotel = [
    {
      id: "ex_1",
      category: "hotel" as const,
      date: "2026-11-02",
      description: "Hotel",
      amount: 300,
      currency: "CAD",
      receipt_name: "hotel.pdf",
    },
  ];
  expect(hotelQuestions(hotel).length).toBeGreaterThanOrEqual(
    hotelQuestions(withoutHotel.claim.expenses).length,
  );
  const funder = withoutHotel.evaluations.find((entry) => entry.step === "funder")!;
  const ordered = orderedItems(funder);
  const firstResolved = ordered.findIndex((item) => item.resolved);
  expect(firstResolved === -1 || ordered.slice(firstResolved).every((item) => item.resolved)).toBe(
    true,
  );
});

it("counts where claims stop between steps", () => {
  expect(
    funnelDrops({
      members: [],
      funnel: [
        { step: "funder", claims: 5 },
        { step: "trip", claims: 3 },
        { step: "flights", claims: 3 },
      ],
      claims_started: 5,
      claims_finished: 0,
      drafts_opened: 0,
    }),
  ).toEqual([
    { step: "funder", reached: 5, lost: 2 },
    { step: "trip", reached: 3, lost: 0 },
    { step: "flights", reached: 3, lost: 0 },
  ]);
});
