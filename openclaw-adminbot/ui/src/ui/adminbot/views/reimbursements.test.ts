/* @vitest-environment jsdom */
// The reimbursement tab's two new halves: choosing the institute, and the pre-submission report.
import { render } from "lit";
import { describe, expect, it } from "vitest";
import type { AdminBotReimbursementCheck } from "../../../../../extensions/adminbot/src/contracts/reimbursement-rules.js";
import type { AdminBotReimbursementState } from "../controllers/admin.ts";
import { renderAdminBotReimbursements, type AdminBotReimbursementProps } from "./reimbursements.ts";

function state(overrides: Partial<AdminBotReimbursementState> = {}): AdminBotReimbursementState {
  return {
    messages: [],
    draft: {},
    missingFields: [],
    receiptNames: [],
    ready: false,
    busy: false,
    error: null,
    artifacts: [],
    ...overrides,
  };
}

function draw(overrides: Partial<AdminBotReimbursementProps> = {}) {
  document.body.replaceChildren();
  const funders: string[] = [];
  const submits: Array<string | undefined> = [];
  const props: AdminBotReimbursementProps = {
    canSubmit: true,
    state: state(),
    onMessage: () => undefined,
    onGenerate: () => undefined,
    onReset: () => undefined,
    onFunderChange: (funder) => funders.push(funder),
    onSubmit: (route) => submits.push(route),
    ...overrides,
  };
  const container = document.createElement("div");
  document.body.append(container);
  render(renderAdminBotReimbursements(props), container);
  return { container, funders, submits };
}

describe("choosing the institute", () => {
  it("keeps guidance specific to the selected institute and does not call an empty draft complete", () => {
    // Before the institute is chosen, the choice is the whole page: the rules that follow depend on it.
    const initial = draw().container;
    expect(initial.querySelector(".adminbot-reimbursement-funder")).not.toBeNull();
    expect(initial.querySelector(".adminbot-reimbursement-workspace")).toBeNull();
    expect(initial.querySelector(".adminbot-reimbursement-warning")).toBeNull();
    const mpi = draw({ state: state({ funder: "MPI-IS" }) }).container;
    expect(mpi.textContent).toContain("MPI IS travel reimbursement form and a signable copy");
    expect(mpi.querySelector(".adminbot-reimbursement-warning")).not.toBeNull();
    expect(mpi.textContent).not.toContain("gizelda.pereira");
    expect(mpi.textContent).not.toContain("DCS Expense Form");
    // No preview of an empty form, so nothing to call complete or to generate from.
    expect(mpi.textContent).not.toContain("Form preview");
    expect(mpi.textContent).not.toContain("0 details needed");
    expect(
      [...mpi.querySelectorAll("button")].some((b) => b.textContent?.includes("Generate MPI form")),
    ).toBe(false);
    const dcs = draw({ state: state({ funder: "DCS" }) }).container;
    expect(dcs.querySelector("adminbot-reimbursement-guide")).not.toBeNull();
  });
  it("offers both and preselects neither", () => {
    const { container } = draw();
    const uoft = container.querySelector<HTMLInputElement>(
      '[data-testid="reimbursement-funder-DCS"]',
    );
    const mpi = container.querySelector<HTMLInputElement>(
      '[data-testid="reimbursement-funder-MPI-IS"]',
    );
    expect(uoft).not.toBeNull();
    expect(mpi).not.toBeNull();
    // Never defaulted: the two rulesets contradict each other, so a guess applies the wrong one
    // wholesale rather than being a near miss.
    expect(uoft?.checked).toBe(false);
    expect(mpi?.checked).toBe(false);
  });

  it("reports the choice", () => {
    const { container, funders } = draw();
    container
      .querySelector<HTMLInputElement>('[data-testid="reimbursement-funder-MPI-IS"]')
      ?.click();
    expect(funders).toEqual(["MPI-IS"]);
  });

  it("locks once a conversation exists, because the rulesets ask different questions", () => {
    const { container } = draw({
      state: state({
        funder: "DCS",
        messages: [{ role: "user", content: "Here are my receipts" }],
      }),
    });
    const uoft = container.querySelector<HTMLInputElement>(
      '[data-testid="reimbursement-funder-DCS"]',
    );
    expect(uoft?.disabled).toBe(true);
    expect(container.textContent).toContain("Start over to change institute");
  });
});

describe("the pre-submission report", () => {
  const blocked: AdminBotReimbursementCheck = {
    funder: "MPI-IS",
    verdict: "do_not_submit",
    blockers: [
      {
        rule_id: "R-MPI.5",
        severity: "blocker",
        title: "Credit card statement attached",
        detail: "The credit card statement is not attached.",
        remedy: "Attach the claimant's credit card statement as proof of payment.",
      },
      {
        rule_id: "R2.1",
        severity: "blocker",
        title: "Business-portion fare quote captured at booking time",
        detail: "Personal and business travel are combined with no business-only quote.",
        remedy: "Attach a fare quote for the business portion only.",
        unrecoverable: true,
      },
    ],
    warnings: [
      {
        rule_id: "R1.11",
        severity: "warn",
        title: "Receipts ordered and numbered",
        detail: "Receipts are not ordered to match the form.",
        remedy: "Order the receipts as the items appear on the form.",
      },
    ],
    unrecoverable: [],
    amounts_checked: [
      { label: "Flight CHF 1174.80", reconciled: true },
      { label: "Hotel EUR 612", reconciled: false, note: "no folio attached" },
    ],
  };

  it("says nothing until an institute is chosen", () => {
    const { container } = draw();
    expect(container.querySelector('[data-testid="reimbursement-check"]')).toBeNull();
  });

  it("names every blocker with its rule id and what to supply", () => {
    const { container } = draw({ state: state({ funder: "MPI-IS", check: blocked }) });
    const panel = container.querySelector('[data-testid="reimbursement-check"]');
    expect(panel?.textContent).toContain("Do not submit");
    // The rule id matters: the finance office quotes them back.
    expect(panel?.textContent).toContain("R-MPI.5");
    expect(panel?.textContent).toContain("credit card statement");
    expect(panel?.textContent).toContain("No forms were generated");
  });

  it("flags what cannot be produced after the fact", () => {
    const { container } = draw({ state: state({ funder: "MPI-IS", check: blocked }) });
    expect(container.textContent).toContain("Cannot be produced after the fact");
  });

  it("separates warnings from blockers", () => {
    const { container } = draw({ state: state({ funder: "MPI-IS", check: blocked }) });
    const warnings = container.querySelector('[data-testid="reimbursement-warnings"]');
    expect(warnings?.textContent).toContain("R1.11");
    expect(warnings?.textContent).not.toContain("R-MPI.5");
  });

  it("lists which amounts reconciled and which did not", () => {
    const { container } = draw({ state: state({ funder: "MPI-IS", check: blocked }) });
    const text = container.textContent ?? "";
    expect(text).toContain("Flight CHF 1174.80 — reconciled");
    expect(text).toContain("no folio attached");
  });

  it("still shows when the package cleared, so 'passed' is distinguishable from 'never ran'", () => {
    const { container } = draw({
      state: state({
        funder: "DCS",
        check: {
          funder: "DCS",
          verdict: "ready_to_submit",
          blockers: [],
          warnings: [],
          unrecoverable: [],
          amounts_checked: [],
        },
      }),
    });
    const panel = container.querySelector('[data-testid="reimbursement-check"]');
    expect(panel?.textContent).toContain("Ready for review");
    expect(panel?.textContent).toContain("UofT DCS");
  });
});

describe("sending the package", () => {
  const artifacts = [
    { filename: "MPI_IS_Reimbursement_Ada.pdf", media_type: "application/pdf", data_base64: "x" },
  ];

  it("offers downloads without a send action to guests", () => {
    const { container } = draw({ state: state({ funder: "DCS", artifacts }), onSubmit: undefined });
    expect(container.textContent).toContain("Nothing has been sent");
    expect(container.textContent).not.toContain("Generate both forms");
    expect(container.querySelector('[data-testid^="reimbursement-submit"]')).toBeNull();
  });
  it("prepares guest email details without exposing unrelated draft data", () => {
    const { container } = draw({
      state: state({
        funder: "DCS",
        artifacts,
        receiptNames: ["ride.pdf"],
        draft: {
          purpose: "Conference",
          currency: "CAD",
          claimant_address: "PRIVATE",
          expenses: [
            { currency: "USD", amount: 20 },
            { currency: "CAD", amount: 10 },
            { currency: "USD", amount: 5 },
          ],
        },
      }),
      onSubmit: undefined,
    });
    const text = container.querySelector<HTMLTextAreaElement>("textarea[readonly]")?.value;
    expect(text).toContain("25.00 USD + 10.00 CAD");
    expect(text).toContain("Requested payout: CAD");
    expect(text).toContain("ride.pdf");
    expect(text).not.toContain("PRIVATE");
  });
  it("resets location and currency when the payer changes", async () => {
    const { container } = draw({ state: state({ funder: "DCS" }) });
    const guide = container.querySelector("adminbot-reimbursement-guide")!;
    await Promise.resolve();
    const root = guide.shadowRoot!;
    async function choose(index: number, value: string) {
      const select = root.querySelectorAll("select")[index]!;
      select.value = value;
      select.dispatchEvent(new Event("change"));
      await Promise.resolve();
    }
    await choose(0, "external");
    await choose(1, "outside");
    await choose(2, "USD");
    expect(root.textContent).toContain("wire or mailed cheque");
    await choose(1, "ca-us");
    expect(root.textContent).toContain("Email for a cheque");
    await choose(2, "CAD");
    expect(root.textContent).toContain("Ask DCS Finance before filing");
    await choose(0, "internal");
    expect(root.querySelectorAll("select")[1]?.value).toBe("");
    await choose(1, "CAD");
    expect(root.textContent).toContain("delegate review");
    await choose(0, "card");
    expect(root.textContent).toContain("PCard");
    expect(root.textContent).not.toContain("delegate review");
  });
  it("offers nothing until forms exist", () => {
    const { container } = draw({ state: state({ funder: "MPI-IS" }) });
    expect(container.querySelector('[data-testid="reimbursement-submit"]')).toBeNull();
  });

  it("names the office before it is pressed", () => {
    const { container } = draw({ state: state({ funder: "MPI-IS", artifacts }) });
    const button = container.querySelector('[data-testid="reimbursement-submit"]');
    // A send button that does not say where it goes is one people press without knowing.
    expect(button?.textContent).toContain("MPI IS secretariat");
    // Whitespace-normalised: the copy wraps across lines in the template.
    const text = (container.textContent ?? "").replace(/\s+/gu, " ");
    expect(text).toContain("replies come to you");
  });

  it("asks a DCS claimant whether they are internal or external, and names the office", () => {
    const { container } = draw({ state: state({ funder: "DCS", artifacts }) });
    expect(container.querySelector('[data-testid="reimbursement-submit"]')).toBeNull();
    expect(
      container.querySelector('[data-testid="reimbursement-submit-external"]')?.textContent,
    ).toContain("DCS finance office");
    expect(
      container.querySelector('[data-testid="reimbursement-submit-internal"]')?.textContent,
    ).toContain("Concur");
    const text = (container.textContent ?? "").replace(/\s+/gu, " ");
    expect(text).toContain("email domain alone does not decide it");
  });

  it("reports the press with the route chosen", () => {
    const dcs = draw({ state: state({ funder: "DCS", artifacts }) });
    dcs.container
      .querySelector<HTMLButtonElement>('[data-testid="reimbursement-submit-external"]')
      ?.click();
    dcs.container
      .querySelector<HTMLButtonElement>('[data-testid="reimbursement-submit-internal"]')
      ?.click();
    const mpi = draw({ state: state({ funder: "MPI-IS", artifacts }) });
    mpi.container.querySelector<HTMLButtonElement>('[data-testid="reimbursement-submit"]')?.click();
    expect([...dcs.submits, ...mpi.submits]).toEqual(["external", "internal", undefined]);
  });

  it("says it is queued for approval, where it goes, and that the check is not finance approval", () => {
    const { container } = draw({
      state: state({
        funder: "MPI-IS",
        artifacts,
        submission: {
          status: "pending_approval",
          to: "secretariat@tue.mpg.de",
          reply_to: "ada@example.org",
        },
      }),
    });
    const sent = container.querySelector('[data-testid="reimbursement-sent"]');
    expect(sent?.textContent).toContain("Queued for an admin to approve");
    expect(sent?.textContent).toContain("secretariat@tue.mpg.de");
    expect(sent?.textContent).toContain("ada@example.org");
    expect(sent?.textContent).toContain("not finance approval");
    // And offers no second send.
    expect(container.querySelector('[data-testid="reimbursement-submit"]')).toBeNull();
  });

  it("shows the Concur steps for an internal DCS claimant and offers no send", () => {
    const { container } = draw({
      state: state({
        funder: "DCS",
        artifacts,
        submission: {
          status: "use_concur",
          instructions: "1. Create an expense report in Concur.",
        },
      }),
    });
    const concur = container.querySelector('[data-testid="reimbursement-concur"]');
    expect(concur?.textContent).toContain("Create an expense report in Concur");
    expect(container.querySelector('[data-testid="reimbursement-submit-external"]')).toBeNull();
  });
});
