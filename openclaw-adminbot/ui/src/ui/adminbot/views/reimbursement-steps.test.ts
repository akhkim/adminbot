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
import {
  canSendDraft,
  checklist,
  orderedItems,
  ReimbursementStepsView,
  visibleQuestions,
} from "./reimbursement-steps.ts";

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

it("opens the Gmail draft once approved, records it, and warns when no finance address is set", async () => {
  const view = claimView({
    current_step: "review",
    finished_at: NOW.toISOString(),
    submission: {
      status: "approved",
      submitted_at: NOW.toISOString(),
      decided_at: NOW.toISOString(),
      decided_by: "admin",
    },
  });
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

function listWith(view: ReimbursementClaimView, step = "review") {
  return {
    ...EMPTY,
    claims: [
      {
        id: view.claim.id,
        title: "Trip",
        current_step: step,
        confirmed_steps: 9,
        updated_at: NOW.toISOString(),
      },
    ],
  };
}

it("asks a finished claim to go to the lab admin first, with no email until approved", async () => {
  const finished = claimView({ current_step: "review", finished_at: NOW.toISOString() });
  const pending = claimView({
    current_step: "review",
    finished_at: NOW.toISOString(),
    submission: { status: "pending", submitted_at: NOW.toISOString() },
  });
  const { calls, root } = await mount((method, path) => {
    if (method === "GET" && path === "/reimbursement-claims") {
      return json(listWith(finished));
    }
    if (method === "GET") {
      return json(finished);
    }
    if (method === "POST" && path.endsWith("/submit")) {
      return json(pending);
    }
    return json({ error: { message: "unexpected" } }, 500);
  });
  (root.querySelector("[data-testid=reimbursement-claims] button") as HTMLButtonElement).click();
  await vi.waitFor(() =>
    expect(root.querySelector("[data-testid=reimbursement-submit]")).not.toBeNull(),
  );
  // One main action: the finished review hides "Everything is correct" and the Gmail button.
  expect(root.querySelector("[data-testid=reimbursement-confirm]")).toBeNull();
  expect(root.querySelector("[data-testid=reimbursement-open-gmail]")).toBeNull();
  expect(root.querySelector("[data-testid=reimbursement-draft-locked]")).not.toBeNull();
  expect(root.querySelector("[data-testid=reimbursement-not-approval]")?.textContent).toContain(
    "not finance approval",
  );
  (root.querySelector("[data-testid=reimbursement-submit]") as HTMLButtonElement).click();
  await vi.waitFor(() =>
    expect(root.querySelector("[data-testid=reimbursement-status]")?.textContent).toBe(
      "Waiting for the lab admin",
    ),
  );
  expect(calls.some((call) => call.method === "POST" && call.path.endsWith("/submit"))).toBe(true);
  expect(root.querySelector("[data-testid=reimbursement-submit]")).toBeNull();
});

it("shows the admin's reason on a returned claim and offers to submit again", async () => {
  const returned = claimView({
    current_step: "review",
    finished_at: NOW.toISOString(),
    submission: {
      status: "returned",
      submitted_at: NOW.toISOString(),
      decided_at: NOW.toISOString(),
      decided_by: "admin",
      note: "Attach the hotel folio, not the booking.",
    },
  });
  const { root } = await mount((method, path) =>
    method === "GET" && path === "/reimbursement-claims"
      ? json(listWith(returned))
      : json(returned),
  );
  (root.querySelector("[data-testid=reimbursement-claims] button") as HTMLButtonElement).click();
  await vi.waitFor(() =>
    expect(root.querySelector("[data-testid=reimbursement-return-note]")?.textContent).toBe(
      "Attach the hotel folio, not the booking.",
    ),
  );
  expect(root.querySelector("[data-testid=reimbursement-submit]")?.textContent).toContain(
    "Submit again",
  );
});

it("sends DCS internal claimants to Concur and lets them email the reference", async () => {
  const internal = claimView({
    funder: "DCS",
    claimant_route: "internal",
    fields: { currency: "CAD" },
    current_step: "review",
    finished_at: NOW.toISOString(),
  });
  const { calls, root } = await mount((method, path, body) => {
    if (method === "GET" && path === "/reimbursement-claims") {
      return json(listWith(internal));
    }
    if (method === "PUT") {
      return json(
        claimView({
          ...internal.claim,
          fields: {
            ...internal.claim.fields,
            ...(body as { fields: Record<string, string> }).fields,
          },
        }),
      );
    }
    return json(internal);
  });
  (root.querySelector("[data-testid=reimbursement-claims] button") as HTMLButtonElement).click();
  await vi.waitFor(() =>
    expect(root.querySelector("[data-testid=reimbursement-concur]")).not.toBeNull(),
  );
  const guide = root.querySelector("adminbot-reimbursement-guide")!.shadowRoot!;
  expect(guide.querySelector("select")).toBeNull();
  expect(guide.textContent).toContain("CAD direct deposit");
  expect(root.querySelector("[data-testid=reimbursement-submit]")).toBeNull();
  expect(root.querySelector("[data-testid=reimbursement-concur]")?.textContent).toContain(
    "delegate review",
  );
  expect(root.querySelector("[data-testid=reimbursement-open-gmail]")).toBeNull();
  const reference = root.querySelector(
    "[data-testid=reimbursement-concur-reference]",
  ) as HTMLInputElement;
  reference.value = "ABC123";
  reference.dispatchEvent(new Event("change"));
  await vi.waitFor(() => expect(calls.some((call) => call.method === "PUT")).toBe(true));
  expect(calls.find((call) => call.method === "PUT")?.body).toEqual({
    fields: { concur_report_reference: "ABC123" },
  });
});

it("lets an admin approve a queued claim and requires a reason to send one back", async () => {
  const queue = [
    {
      id: "rc_queued",
      title: "NeurIPS trip",
      member_id: "m-ada",
      claimant_name: "Ada Synthetic",
      funder: "DCS" as const,
      submitted_at: NOW.toISOString(),
    },
  ];
  let decided = false;
  const { calls, root } = await mount((method, path) => {
    if (method === "GET" && path === "/reimbursement-claims") {
      return json({ ...EMPTY, admin: true, queue: decided ? [] : queue });
    }
    if (method === "POST" && path.endsWith("/decision")) {
      decided = true;
      return json(claimView());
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
    expect(root.querySelector("[data-testid=reimbursement-queue] li")).not.toBeNull(),
  );
  (root.querySelector("[data-testid=reimbursement-return]") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(root.querySelector(".error")?.textContent).toContain("fix"));
  expect(calls.some((call) => call.path.endsWith("/decision"))).toBe(false);

  const corrections = root.querySelectorAll<HTMLButtonElement>(
    "[data-testid=reimbursement-queue] details button",
  );
  corrections[0]!.click();
  await Promise.resolve();
  corrections[1]!.click();
  await Promise.resolve();
  expect(corrections[0]!.disabled).toBe(true);
  const note = root.querySelector<HTMLTextAreaElement>(
    "[data-testid=reimbursement-queue] textarea",
  )!;
  expect(note.value).toContain("research");
  expect(note.value).toContain("itemized receipt");
  expect(calls.some((call) => call.path.endsWith("/decision"))).toBe(false);
  const approve = root.querySelector<HTMLButtonElement>("[data-testid=reimbursement-approve]")!;
  expect(approve.disabled).toBe(true);
  expect(
    root.querySelector("[data-testid=reimbursement-return]")?.classList.contains("primary"),
  ).toBe(true);
  note.value = "";
  note.dispatchEvent(new Event("input"));
  await Promise.resolve();
  expect(approve.disabled).toBe(false);
  approve.click();
  await vi.waitFor(() =>
    expect(root.querySelector("[data-testid=reimbursement-queue]")?.textContent).toContain(
      "No claims are waiting",
    ),
  );
  expect(calls.find((call) => call.path.endsWith("/decision"))).toMatchObject({
    method: "POST",
    path: "/reimbursement-claims/rc_queued/decision",
    body: { decision: "approve" },
  });
});

it("shows a checklist of every check on the claim and the step progress", async () => {
  const view = claimView({ funder: "DCS", current_step: "claimant" });
  const { root } = await mount((method, path) =>
    method === "GET" && path === "/reimbursement-claims"
      ? json(listWith(view, "claimant"))
      : json(view),
  );
  (root.querySelector("[data-testid=reimbursement-claims] button") as HTMLButtonElement).click();
  await vi.waitFor(() =>
    expect(root.querySelector("[data-testid=reimbursement-checklist]")).not.toBeNull(),
  );
  const list = checklist(view.evaluations);
  expect(root.querySelector("[data-testid=reimbursement-checklist]")?.textContent).toContain(
    `${list.done} of ${list.total} done`,
  );
  expect(root.querySelectorAll("[data-testid=reimbursement-checklist] li").length).toBe(list.total);
  // Steps after the one the member is on are still to do: a muted circle, never a red cross.
  const todo = [...root.querySelectorAll("[data-testid=reimbursement-checklist] li.todo")];
  expect(todo.length).toBeGreaterThan(0);
  expect(todo.every((li) => li.querySelector(".mark")?.textContent === "○")).toBe(true);
  expect(root.querySelector("[data-testid=reimbursement-progress]")?.textContent).toContain(
    "Step 3 of 10",
  );
  // About you: the name is shown, not editable, and DCS asks internal or external.
  expect(root.querySelector("[data-testid=reimbursement-locked-claimant_name]")?.textContent).toBe(
    "Ada Synthetic",
  );
  expect(root.querySelector("[data-testid=reimbursement-route-internal]")).not.toBeNull();
  const hint = root.querySelector("[data-testid=reimbursement-route-hint]")?.textContent ?? "";
  expect(hint).toContain("cs.toronto");
  expect(hint).toContain("UofT payroll");
  expect(hint).toContain("lab admin");
});

it("asks the wire question of DCS claims only, and gates the email on approval", () => {
  const flags = (funder?: "DCS" | "MPI-IS") =>
    visibleQuestions("claimant", [], funder).map((question) => question.flag);
  expect(flags("DCS")).toContain("payment_by_wire");
  expect(flags("MPI-IS")).not.toContain("payment_by_wire");

  const base = claimView().claim;
  const finished = { ...base, finished_at: NOW.toISOString() };
  expect(canSendDraft(base)).toBe(false);
  expect(canSendDraft(finished)).toBe(false);
  expect(
    canSendDraft({
      ...finished,
      submission: { status: "approved", submitted_at: NOW.toISOString() },
    }),
  ).toBe(true);
  expect(
    canSendDraft({
      ...finished,
      funder: "DCS",
      claimant_route: "internal",
      fields: { currency: "CAD", concur_report_reference: "ABC" },
    }),
  ).toBe(true);
});
