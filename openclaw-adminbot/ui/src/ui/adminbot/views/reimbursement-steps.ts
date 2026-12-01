// Reimbursement prep, one step at a time.
//
// A claim walks funder -> trip -> flights -> hotel -> transport -> meals -> registration ->
// documents -> review. Each step shows what it needs, the checks that stand against it, and one
// "Is this correct?" button that the service refuses while any check is unresolved. Every change
// is saved as it is made, so a member who closes the tab comes back to the same step.
//
// Nothing here writes to the finance office. The last step builds an email the member opens in
// their own Gmail or mail app; AdminBot only notes that the button was pressed.
import { css, html, LitElement, nothing, type PropertyValues, type TemplateResult } from "lit";
import { property, state } from "lit/decorators.js";
import { live } from "lit/directives/live.js";
import {
  ADMINBOT_FUNDER_LABELS,
  adminBotReimbursementFunders,
  type AdminBotReimbursementFunder,
} from "../../../../../extensions/adminbot/src/contracts/reimbursement-rules.js";
import {
  REIMBURSEMENT_STEP_IDS,
  type ReimbursementAnswerFlag,
  type ReimbursementClaimExpense,
  type ReimbursementClaimField,
  type ReimbursementClaimPatch,
  type ReimbursementClaimView,
  type ReimbursementExpenseCategory,
  type ReimbursementStepEvaluation,
  type ReimbursementStepId,
  type ReimbursementStepItem,
  type ReimbursementStepsOverview,
} from "../../../../../extensions/adminbot/src/contracts/reimbursement-steps.js";
import { HOTEL_RECEIPT_ELEMENTS } from "../../../../../extensions/adminbot/src/workflows/reimbursements/hotel-receipt.js";
import { GOOD_RECEIPT_GUIDANCE } from "../../../../../extensions/adminbot/src/workflows/reimbursements/receipt-guidance.js";
import {
  previousReimbursementStep,
  REIMBURSEMENT_STEPS,
  reimbursementStep,
} from "../../../../../extensions/adminbot/src/workflows/reimbursements/steps.js";
import { renderSkeleton, skeletonStyles } from "../../loading/skeleton.ts";
import {
  downloadText,
  openApprovedExample,
  reimbursementStepsApi as api,
  type StepsClient,
} from "../api/reimbursement-steps.ts";
import { peekAuthedRead } from "../auth/session.ts";

const STEP_COUNT = REIMBURSEMENT_STEP_IDS.length;

function stepNumber(id: ReimbursementStepId): number {
  return REIMBURSEMENT_STEP_IDS.indexOf(id) + 1;
}

function day(iso: string | undefined): string {
  return iso ? iso.slice(0, 10) : "";
}

function newExpense(
  category: ReimbursementExpenseCategory,
  currency: string,
): ReimbursementClaimExpense {
  const id =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? `ex_${crypto.randomUUID().slice(0, 12)}`
      : `ex_${Date.now().toString(36)}`;
  return {
    id,
    category,
    date: "",
    description: "",
    amount: 0,
    currency,
    receipt_name: "",
    ...(category === "hotel" ? { hotel: { facts: {} } } : {}),
  };
}

/** Which questions a step asks: a question about hotels is not asked of a claim with no hotel. */
export function visibleQuestions(
  step: ReimbursementStepId,
  expenses: readonly ReimbursementClaimExpense[],
) {
  return reimbursementStep(step).questions.filter(
    (question) =>
      !question.needs || expenses.some((expense) => expense.category === question.needs),
  );
}

/** Checks the member still has to deal with, then the ones that already pass. */
function checksLeft(evaluation: ReimbursementStepEvaluation): string {
  const open = evaluation.items.filter((item) => !item.resolved).length;
  return `${open} ${open === 1 ? "check" : "checks"} left on this step`;
}

export function orderedItems(evaluation: ReimbursementStepEvaluation): ReimbursementStepItem[] {
  return [
    ...evaluation.items.filter((item) => !item.resolved),
    ...evaluation.items.filter((item) => item.resolved),
  ];
}

export class ReimbursementStepsView extends LitElement {
  @property() baseUrl = "";
  @property() sessionToken = "";
  @state() private overview: ReimbursementStepsOverview | null = null;
  @state() private view: ReimbursementClaimView | null = null;
  /** The step on screen. Usually the claim's current step; Back and the stepper move it. */
  @state() private shown: ReimbursementStepId = "funder";
  @state() private busy = false;
  @state() private error = "";
  @state() private notice = "";
  private request = 0;
  // Saves run one after another, so a later edit never lands before an earlier one.
  private saving: Promise<unknown> = Promise.resolve();

  static override styles = [
    skeletonStyles,
    css`
      :host {
        display: block;
        max-width: 820px;
        color: var(--text);
      }
      h2,
      h3 {
        margin: 0;
        font-size: 17px;
        font-weight: 600;
      }
      h3 {
        font-size: 14px;
      }
      p {
        margin: 0;
      }
      input,
      select,
      textarea,
      button {
        font: inherit;
        color: inherit;
        background: transparent;
        border: 1px solid var(--input, var(--border));
        border-radius: var(--radius-md);
        padding: var(--space-1) var(--space-2);
      }
      textarea {
        width: 100%;
        min-height: 3.5rem;
        box-sizing: border-box;
      }
      button {
        cursor: pointer;
      }
      button:disabled {
        cursor: default;
        opacity: 0.55;
      }
      button.primary {
        background: var(--accent);
        border-color: var(--accent);
        color: var(--accent-foreground, #fff);
        font-weight: 600;
      }
      button.link {
        border: 0;
        padding: 0;
        color: var(--accent);
      }
      button.link.danger {
        color: var(--danger);
      }
      .muted {
        color: var(--muted);
        font-size: var(--control-ui-text-sm);
      }
      .error {
        color: var(--danger);
      }
      .notice {
        color: var(--accent);
      }
      section {
        display: grid;
        gap: var(--space-3);
        padding: var(--space-4) 0;
        border-top: 1px solid var(--border);
      }
      section:first-of-type {
        border-top: 0;
        padding-top: 0;
      }
      ul {
        list-style: none;
        margin: 0;
        padding: 0;
      }
      /* Rows, not cards: hairlines between rows, nothing boxed. */
      .rows > li {
        border-bottom: 1px solid var(--border);
        padding: var(--space-3) 0;
        display: grid;
        gap: var(--space-1);
      }
      .rows > li:last-child {
        border-bottom: 0;
      }
      .head {
        display: flex;
        flex-wrap: wrap;
        gap: var(--space-2);
        align-items: baseline;
        justify-content: space-between;
      }
      /* The stepper: a numbered strip on wide screens, "Step n of 9" on a phone. */
      .stepper {
        display: flex;
        flex-wrap: wrap;
        gap: var(--space-1) var(--space-3);
        font-size: var(--control-ui-text-sm);
      }
      .stepper button {
        border: 0;
        padding: 0;
        color: var(--muted);
      }
      .stepper button[aria-current="step"] {
        color: var(--text);
        font-weight: 600;
      }
      .stepper button.done {
        color: var(--accent);
      }
      .stepper-compact {
        display: none;
      }
      @media (max-width: 560px) {
        .stepper {
          display: none;
        }
        .stepper-compact {
          display: block;
        }
      }
      .fields {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(16rem, 1fr));
        gap: var(--space-3);
      }
      label.field {
        display: grid;
        gap: var(--space-1);
        font-size: var(--control-ui-text-sm);
      }
      .segmented {
        display: flex;
        gap: var(--space-2);
        flex-wrap: wrap;
      }
      .segmented button[aria-pressed="true"] {
        border-color: var(--accent);
        color: var(--accent);
        font-weight: 600;
      }
      .question {
        display: flex;
        flex-wrap: wrap;
        gap: var(--space-2);
        align-items: center;
        justify-content: space-between;
      }
      .expense {
        display: grid;
        grid-template-columns: 9rem 1fr 7rem 5rem;
        gap: var(--space-2);
      }
      .expense input {
        min-width: 0;
      }
      @media (max-width: 560px) {
        .expense {
          grid-template-columns: 1fr 1fr;
        }
      }
      .ticks {
        display: grid;
        gap: var(--space-1);
        font-size: var(--control-ui-text-sm);
      }
      .ticks label {
        display: flex;
        gap: var(--space-2);
        align-items: flex-start;
      }
      .check {
        display: grid;
        gap: var(--space-1);
      }
      .check .mark {
        font-weight: 600;
      }
      .check.open .mark {
        color: var(--danger);
      }
      .check.ok .mark {
        color: var(--accent);
      }
      details > summary {
        cursor: pointer;
        color: var(--muted);
        font-size: var(--control-ui-text-sm);
      }
      .actions {
        display: flex;
        flex-wrap: wrap;
        gap: var(--space-2);
        align-items: center;
      }
      pre {
        white-space: pre-wrap;
        font: inherit;
        font-size: var(--control-ui-text-sm);
        margin: 0;
        padding-left: var(--space-3);
        border-left: 2px solid var(--border);
      }
      :focus-visible {
        outline: 2px solid var(--accent);
        outline-offset: 3px;
      }
    `,
  ];

  private get client(): StepsClient {
    return { baseUrl: this.baseUrl.replace(/\/+$/u, ""), token: this.sessionToken };
  }

  protected override willUpdate(changed: PropertyValues) {
    if (changed.has("sessionToken") || changed.has("baseUrl")) {
      this.overview = null;
      this.view = null;
      void this.loadOverview();
    }
  }

  private readonly onVisible = () => {
    if (document.visibilityState === "visible" && this.sessionToken && !this.busy) {
      void (this.view ? this.openClaim(this.view.claim.id, false) : this.loadOverview());
    }
  };

  override connectedCallback() {
    super.connectedCallback();
    document.addEventListener("visibilitychange", this.onVisible);
  }

  override disconnectedCallback() {
    this.request += 1;
    document.removeEventListener("visibilitychange", this.onVisible);
    super.disconnectedCallback();
  }

  // --- loading -------------------------------------------------------------------------------

  private async loadOverview() {
    const request = ++this.request;
    if (!this.sessionToken) {
      this.error = "Sign in to prepare a reimbursement.";
      return;
    }
    const seen = peekAuthedRead(
      this.client.baseUrl,
      "/reimbursement-claims",
      this.sessionToken,
    ) as ReimbursementStepsOverview | null;
    if (Array.isArray(seen?.claims)) {
      this.overview = seen;
    }
    const result = await api.overview(this.client);
    if (request !== this.request) {
      return;
    }
    if (!result.ok) {
      this.error = result.message;
      return;
    }
    this.error = "";
    this.overview = result.body;
    if (result.body.admin) {
      // Only an admin's page loads the library code; members never fetch it.
      void import("./reimbursement-library.ts");
    }
  }

  private async openClaim(id: string, jump = true) {
    const request = ++this.request;
    this.busy = true;
    try {
      const result = await api.claim(this.client, id);
      if (request !== this.request) {
        return;
      }
      if (!result.ok) {
        this.error = result.message;
        return;
      }
      this.error = "";
      this.show(result.body, jump);
    } finally {
      if (request === this.request) {
        this.busy = false;
      }
    }
  }

  private show(view: ReimbursementClaimView, jump: boolean) {
    this.view = view;
    if (jump) {
      this.shown = view.claim.current_step;
    }
  }

  private async startClaim() {
    this.busy = true;
    try {
      const result = await api.create(this.client);
      if (!result.ok) {
        this.error = result.message;
        return;
      }
      this.error = "";
      this.show(result.body, true);
    } finally {
      this.busy = false;
    }
  }

  private async deleteClaim() {
    const view = this.view;
    if (!view || !window.confirm("Delete this claim and everything entered in it?")) {
      return;
    }
    const result = await api.remove(this.client, view.claim.id);
    if (!result.ok) {
      this.error = result.message;
      return;
    }
    this.view = null;
    await this.loadOverview();
  }

  private backToList() {
    this.view = null;
    this.notice = "";
    void this.loadOverview();
  }

  // --- saving --------------------------------------------------------------------------------

  /** Saves one change. The answer replaces the claim on screen, checks and all. */
  private save(patch: ReimbursementClaimPatch): Promise<void> {
    const view = this.view;
    if (!view) {
      return Promise.resolve();
    }
    const id = view.claim.id;
    const run = this.saving.then(async () => {
      const result = await api.update(this.client, id, patch);
      if (this.view?.claim.id !== id) {
        return;
      }
      if (!result.ok) {
        this.error = result.message;
        return;
      }
      this.error = "";
      this.show(result.body, false);
    });
    this.saving = run.catch(() => undefined);
    return run;
  }

  private saveExpenses(
    change: (expenses: ReimbursementClaimExpense[]) => ReimbursementClaimExpense[],
  ) {
    const view = this.view;
    if (!view) {
      return;
    }
    const expenses = change(view.claim.expenses.map((expense) => ({ ...expense })));
    // Drawn at once, saved behind: the row does not blink while the service answers.
    this.view = { ...view, claim: { ...view.claim, expenses } };
    void this.save({ expenses });
  }

  private updateExpense(id: string, change: Partial<ReimbursementClaimExpense>) {
    this.saveExpenses((expenses) =>
      expenses.map((expense) => (expense.id === id ? { ...expense, ...change } : expense)),
    );
  }

  private async confirm() {
    const view = this.view;
    if (!view) {
      return;
    }
    this.busy = true;
    try {
      await this.saving;
      const step = this.shown;
      const result = await api.confirm(this.client, view.claim.id, step);
      if (!result.ok) {
        this.error = result.message;
        return;
      }
      this.error = "";
      if (result.body.confirmed) {
        this.notice = "";
        this.show(result.body.view, true);
        if (step === "review") {
          this.notice = "Claim finished. Open the email below if you have not sent it yet.";
          this.shown = "review";
        }
      } else {
        this.notice = "";
        this.show(result.body.view, false);
        this.error = "Some checks on this step still need an answer or a note.";
      }
    } finally {
      this.busy = false;
    }
  }

  private back() {
    const previous = previousReimbursementStep(this.shown);
    this.shown = previous;
    this.error = "";
    void this.save({ current_step: previous });
  }

  private goTo(step: ReimbursementStepId) {
    this.shown = step;
    this.error = "";
    void this.save({ current_step: step });
  }

  private async openDraft(kind: "gmail" | "mailto") {
    const view = this.view;
    if (!view) {
      return;
    }
    const url = kind === "gmail" ? view.draft.gmail_url : view.draft.mailto_url;
    if (kind === "gmail") {
      window.open(url, "_blank", "noopener");
    } else {
      window.location.href = url;
    }
    void api.draftOpened(this.client, view.claim.id);
  }

  // --- rendering -----------------------------------------------------------------------------

  override render() {
    return html`
      ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
      ${this.notice ? html`<p class="notice" role="status">${this.notice}</p>` : nothing}
      ${this.view ? this.renderClaim(this.view) : this.renderList()}
    `;
  }

  private renderList() {
    const overview = this.overview;
    if (!overview) {
      return this.sessionToken
        ? renderSkeleton({
            count: 3,
            label: "Loading your claims",
            testId: "reimbursement-steps-loading",
          })
        : nothing;
    }
    return html`<section>
        <div class="head">
          <h2>Reimbursements</h2>
          <button
            type="button"
            class="primary"
            data-testid="reimbursement-start"
            ?disabled=${this.busy}
            @click=${() => void this.startClaim()}
          >
            Start a claim
          </button>
        </div>
        ${overview.claims.length === 0
          ? html`<p class="muted" data-testid="reimbursement-empty">
              No claims yet. Start one and AdminBot walks you through it step by step.
            </p>`
          : html`<ul class="rows" data-testid="reimbursement-claims">
              ${overview.claims.map(
                (claim) => html`<li>
                  <div class="head">
                    <button
                      type="button"
                      class="link"
                      @click=${() => void this.openClaim(claim.id)}
                    >
                      ${claim.title}
                    </button>
                    <span class="muted"
                      >${claim.finished_at
                        ? `Finished ${day(claim.finished_at)}`
                        : `Step ${stepNumber(claim.current_step)} of ${STEP_COUNT}: ${reimbursementStep(claim.current_step).title}`}</span
                    >
                  </div>
                  <span class="muted">Last changed ${day(claim.updated_at)}</span>
                </li>`,
              )}
            </ul>`}
      </section>
      ${overview.admin
        ? html`<adminbot-reimbursement-library
            .baseUrl=${this.baseUrl}
            .sessionToken=${this.sessionToken}
          ></adminbot-reimbursement-library>`
        : nothing}`;
  }

  private renderClaim(view: ReimbursementClaimView) {
    const claim = view.claim;
    const step = reimbursementStep(this.shown);
    const evaluation = view.evaluations.find((entry) => entry.step === this.shown);
    return html`<section>
      <div class="head">
        <button type="button" class="link" @click=${() => this.backToList()}>All claims</button>
        <button type="button" class="link danger" @click=${() => void this.deleteClaim()}>
          Delete claim
        </button>
      </div>
      <nav aria-label="Steps">
        <div class="stepper">
          ${REIMBURSEMENT_STEPS.map(
            (entry, index) => html`<button
              type="button"
              class=${claim.confirmed.includes(entry.id) ? "done" : ""}
              aria-current=${entry.id === this.shown ? "step" : "false"}
              @click=${() => this.goTo(entry.id)}
            >
              ${index + 1}. ${entry.title}${claim.confirmed.includes(entry.id) ? " ✓" : ""}
            </button>`,
          )}
        </div>
        <p class="stepper-compact muted">Step ${stepNumber(this.shown)} of ${STEP_COUNT}</p>
      </nav>
      <div>
        <h2 data-testid="reimbursement-step-title">${step.title}</h2>
        <p class="muted">${step.intro}</p>
      </div>
      ${this.shown === "funder" ? this.renderFunder(claim.funder) : nothing}
      ${step.fields.length ? this.renderFields(view) : nothing} ${this.renderQuestions(view)}
      ${step.category ? this.renderExpenses(view, step.category) : nothing}
      ${evaluation ? this.renderChecks(view, evaluation) : nothing}
      ${this.shown === "review" ? this.renderReview(view) : nothing}
      <div class="actions">
        ${this.shown !== "funder"
          ? html`<button type="button" ?disabled=${this.busy} @click=${() => this.back()}>
              Back
            </button>`
          : nothing}
        <button
          type="button"
          class="primary"
          data-testid="reimbursement-confirm"
          ?disabled=${this.busy}
          @click=${() => void this.confirm()}
        >
          ${this.shown === "review" ? "Everything is correct" : "Is this correct? Yes, next"}
        </button>
        ${evaluation && !evaluation.can_confirm
          ? html`<span class="muted">${checksLeft(evaluation)}</span>`
          : nothing}
      </div>
    </section>`;
  }

  private renderFunder(funder: AdminBotReimbursementFunder | undefined) {
    return html`<div class="segmented" role="group" aria-label="Funder">
      ${adminBotReimbursementFunders.map(
        (option) => html`<button
          type="button"
          aria-pressed=${funder === option ? "true" : "false"}
          @click=${() => void this.save({ funder: option })}
        >
          ${ADMINBOT_FUNDER_LABELS[option]}
        </button>`,
      )}
    </div>`;
  }

  private renderFields(view: ReimbursementClaimView) {
    const step = reimbursementStep(this.shown);
    return html`<div class="fields">
      ${step.fields.map(
        ({ field, label }) => html`<label class="field">
          ${label}
          <input
            .value=${live(view.claim.fields[field] ?? "")}
            @change=${(event: Event) =>
              void this.save({
                fields: { [field]: (event.target as HTMLInputElement).value } as Partial<
                  Record<ReimbursementClaimField, string>
                >,
              })}
          />
        </label>`,
      )}
    </div>`;
  }

  private renderQuestions(view: ReimbursementClaimView) {
    const questions = visibleQuestions(this.shown, view.claim.expenses);
    if (questions.length === 0) {
      return nothing;
    }
    return html`<ul class="rows">
      ${questions.map(({ flag, question }) => {
        const answer = view.claim.answers[flag];
        return html`<li class="question">
          <span>${question}</span>
          <span class="segmented">
            ${([true, false] as const).map(
              (value) => html`<button
                type="button"
                aria-pressed=${answer === value ? "true" : "false"}
                @click=${() => void this.save({ answers: { [flag]: value } })}
              >
                ${value ? "Yes" : "No"}
              </button>`,
            )}
          </span>
        </li>`;
      })}
    </ul>`;
  }

  private renderExpenses(view: ReimbursementClaimView, category: ReimbursementExpenseCategory) {
    const rows = view.claim.expenses.filter((expense) => expense.category === category);
    const examples = view.examples.filter((example) => example.category === category);
    const currency = view.claim.fields.currency ?? "";
    return html`<div>
        <h3>Receipts</h3>
        ${rows.length === 0
          ? html`<p class="muted">Nothing here yet. Skip this step if you have none.</p>`
          : html`<ul class="rows" data-testid="reimbursement-expenses">
              ${rows.map((expense) => this.renderExpense(expense))}
            </ul>`}
        <button
          type="button"
          class="link"
          data-testid="reimbursement-add-expense"
          @click=${() =>
            this.saveExpenses((expenses) => [...expenses, newExpense(category, currency)])}
        >
          Add a receipt
        </button>
      </div>
      <details>
        <summary>What a good receipt shows</summary>
        <ul class="rows">
          ${GOOD_RECEIPT_GUIDANCE[category].map((line) => html`<li>${line}</li>`)}
        </ul>
        ${examples.length
          ? html`<p class="muted">Receipts finance accepted before:</p>
              <ul class="rows">
                ${examples.map(
                  (example) => html`<li>
                    <button
                      type="button"
                      class="link"
                      @click=${async () => {
                        const failed = await openApprovedExample(this.client, example.id);
                        if (failed) {
                          this.error = failed;
                        }
                      }}
                    >
                      ${example.title}
                    </button>
                    ${example.note ? html`<span class="muted">${example.note}</span>` : nothing}
                  </li>`,
                )}
              </ul>`
          : nothing}
      </details>`;
  }

  private renderExpense(expense: ReimbursementClaimExpense) {
    const text = (key: keyof ReimbursementClaimExpense) => (event: Event) =>
      this.updateExpense(expense.id, { [key]: (event.target as HTMLInputElement).value });
    return html`<li>
      <div class="expense">
        <input type="date" aria-label="Date" .value=${live(expense.date)} @change=${text("date")} />
        <input
          aria-label="What it was"
          placeholder="What it was"
          .value=${live(expense.description)}
          @change=${text("description")}
        />
        <input
          type="number"
          step="0.01"
          min="0"
          aria-label="Amount"
          .value=${live(expense.amount ? String(expense.amount) : "")}
          @change=${(event: Event) =>
            this.updateExpense(expense.id, {
              amount: Number.parseFloat((event.target as HTMLInputElement).value) || 0,
            })}
        />
        <input
          aria-label="Currency"
          placeholder="CAD"
          .value=${live(expense.currency)}
          @change=${text("currency")}
        />
      </div>
      <input
        aria-label="Receipt file name"
        placeholder="Receipt file name, as you will attach it"
        .value=${live(expense.receipt_name)}
        @change=${text("receipt_name")}
      />
      <div class="ticks">
        <label>
          <input
            type="checkbox"
            .checked=${live(expense.receipt_shows_amount_and_date === true)}
            @change=${(event: Event) =>
              this.updateExpense(expense.id, {
                receipt_shows_amount_and_date: (event.target as HTMLInputElement).checked,
              })}
          />
          The receipt shows this amount and this date
        </label>
        ${expense.category === "hotel" ? this.renderHotelFacts(expense) : nothing}
      </div>
      <button
        type="button"
        class="link danger"
        @click=${() =>
          this.saveExpenses((expenses) => expenses.filter((entry) => entry.id !== expense.id))}
      >
        Remove
      </button>
    </li>`;
  }

  private renderHotelFacts(expense: ReimbursementClaimExpense) {
    const facts = expense.hotel?.facts ?? {};
    return html`<span class="muted">The hotel receipt shows:</span>
      ${HOTEL_RECEIPT_ELEMENTS.map(
        (element) => html`<label>
          <input
            type="checkbox"
            .checked=${live(facts[element.key] === true)}
            @change=${(event: Event) =>
              this.updateExpense(expense.id, {
                hotel: {
                  ...expense.hotel,
                  facts: { ...facts, [element.key]: (event.target as HTMLInputElement).checked },
                },
              })}
          />
          ${element.label}
        </label>`,
      )}
      <details>
        <summary>Paste the receipt text to check it</summary>
        <textarea
          aria-label="Hotel receipt text"
          .value=${live(expense.hotel?.text ?? "")}
          @change=${(event: Event) =>
            this.updateExpense(expense.id, {
              hotel: { facts, text: (event.target as HTMLTextAreaElement).value },
            })}
        ></textarea>
      </details>`;
  }

  private renderChecks(view: ReimbursementClaimView, evaluation: ReimbursementStepEvaluation) {
    if (evaluation.items.length === 0) {
      return nothing;
    }
    return html`<div>
      <h3>Checks</h3>
      <ul class="rows" data-testid="reimbursement-checks">
        ${orderedItems(evaluation).map((item) => this.renderCheck(view, item))}
      </ul>
    </div>`;
  }

  private renderCheck(view: ReimbursementClaimView, item: ReimbursementStepItem): TemplateResult {
    const open = !item.resolved;
    const answer = item.answer;
    return html`<li class="check ${open ? "open" : "ok"}" data-key=${item.key}>
      <span
        ><span class="mark">${item.passes ? "✓" : item.resolved ? "✎" : "✗"}</span> ${item.title}
        ${item.rule_id ? html`<span class="muted">${item.rule_id}</span>` : nothing}</span
      >
      ${open ? html`<span class="muted">${item.detail}</span><span>${item.remedy}</span>` : nothing}
      ${answer && item.kind === "rule"
        ? html`<label class="ticks"
            ><span
              ><input
                type="checkbox"
                .checked=${live(view.claim.answers[answer] === true)}
                @change=${(event: Event) =>
                  void this.save({
                    answers: {
                      [answer]: (event.target as HTMLInputElement).checked ? true : null,
                    } as Partial<Record<ReimbursementAnswerFlag, boolean | null>>,
                  })}
              />
              Done</span
            ></label
          >`
        : nothing}
      ${item.kind === "returned"
        ? html`<label class="ticks"
            ><span
              ><input
                type="checkbox"
                .checked=${live(view.claim.acknowledged[item.key] === true)}
                @change=${(event: Event) =>
                  void this.save({
                    acknowledged: { [item.key]: (event.target as HTMLInputElement).checked },
                  })}
              />
              My receipt does not have this problem</span
            ></label
          >`
        : nothing}
      ${item.justifiable && !item.passes
        ? html`<label class="field"
            ><span class="muted">Can't meet this? Explain why. The note goes to finance.</span>
            <textarea
              data-testid="reimbursement-justification"
              .value=${live(view.claim.justifications[item.key] ?? "")}
              @change=${(event: Event) =>
                void this.save({
                  justifications: { [item.key]: (event.target as HTMLTextAreaElement).value },
                })}
            ></textarea>
          </label>`
        : nothing}
    </li>`;
  }

  private renderReview(view: ReimbursementClaimView) {
    const draft = view.draft;
    return html`<div>
        <h3>Notes going to finance</h3>
        ${view.justifications.length === 0
          ? html`<p class="muted">None. Every check passes on its own.</p>`
          : html`<ul class="rows">
              ${view.justifications.map(
                (entry) => html`<li>
                  <span>${entry.check}${entry.rule_id ? ` (${entry.rule_id})` : ""}</span>
                  <span class="muted">${entry.text}</span>
                </li>`,
              )}
            </ul>`}
      </div>
      <div>
        <h3>Email to finance</h3>
        ${draft.to
          ? html`<p class="muted">To ${draft.to} · ${draft.subject}</p>`
          : html`<p class="error">
              No finance address is set yet, so the email opens without a recipient. Ask an admin to
              set it.
            </p>`}
        <details>
          <summary>Preview</summary>
          <pre data-testid="reimbursement-draft">${draft.body}</pre>
        </details>
        ${draft.attachments.length
          ? html`<p class="muted">Attach: ${draft.attachments.join(", ")}</p>`
          : nothing}
        <div class="actions">
          <button
            type="button"
            class="primary"
            data-testid="reimbursement-open-gmail"
            @click=${() => void this.openDraft("gmail")}
          >
            Open in Gmail
          </button>
          <button type="button" @click=${() => void this.openDraft("mailto")}>
            Open in mail app
          </button>
          ${draft.shortened
            ? html`<button
                type="button"
                class="link"
                @click=${() => downloadText("reimbursement-summary.txt", draft.summary)}
              >
                Download full summary to attach
              </button>`
            : nothing}
        </div>
        <p class="muted">
          AdminBot does not send anything. Check the email, attach your receipts, then send it
          yourself.
        </p>
      </div>`;
  }
}

if (!customElements.get("adminbot-reimbursement-steps")) {
  customElements.define("adminbot-reimbursement-steps", ReimbursementStepsView);
}

declare global {
  interface HTMLElementTagNameMap {
    "adminbot-reimbursement-steps": ReimbursementStepsView;
  }
}
