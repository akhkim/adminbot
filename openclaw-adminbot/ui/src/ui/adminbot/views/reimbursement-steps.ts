// Reimbursement prep, one step at a time.
//
// A claim walks funder -> trip -> about you -> flights -> hotel -> transport -> meals ->
// registration -> documents -> review. Each step shows what it needs, the checks that stand against
// it, and one "Is this correct?" button that the service refuses while any check is unresolved. A
// checklist beside the step lists every check on the claim and ticks them off as they pass. Every
// change is saved as it is made, so a member who closes the tab comes back to the same step.
//
// Nothing here writes to the finance office. A finished claim goes to a lab admin, who approves it
// or sends it back with a reason; once approved, the member opens the email in their own Gmail or
// mail app. DCS internal CAD claimants request delegate review in Concur.
import { css, html, LitElement, nothing, type PropertyValues, type TemplateResult } from "lit";
import { property, state } from "lit/decorators.js";
import { live } from "lit/directives/live.js";
import {
  ADMINBOT_FUNDER_LABELS,
  adminBotReimbursementFunders,
  type AdminBotReimbursementFunder,
} from "../../../../../extensions/adminbot/src/contracts/reimbursement-rules.js";
import {
  CLAIMANT_ROUTE_HINT,
  CONCUR_STEPS,
  claimRoute,
  dcsRoute,
  filingMethod,
  REIMBURSEMENT_STEP_IDS,
  type ReimbursementAnswerFlag,
  type ReimbursementClaim,
  type ReimbursementClaimExpense,
  type ReimbursementClaimField,
  type ReimbursementClaimPatch,
  type ReimbursementClaimView,
  type ReimbursementExpenseCategory,
  type ReimbursementQueueEntry,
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
import { regionPicker, routeAdvice } from "./reimbursement-guide.ts";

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

/**
 * Which questions a step asks: a question about hotels is not asked of a claim with no hotel, and
 * a question for one funder (the DCS wire form) is not asked of a claim another funder pays.
 */
export function visibleQuestions(
  step: ReimbursementStepId,
  expenses: readonly ReimbursementClaimExpense[],
  funder?: AdminBotReimbursementFunder,
) {
  return reimbursementStep(step).questions.filter(
    (question) =>
      (!question.needs || expenses.some((expense) => expense.category === question.needs)) &&
      (!question.funder || question.funder === funder),
  );
}

/** Name and email come from the member's profile; the page shows them but does not edit them. */
const LOCKED_FIELDS: ReadonlySet<ReimbursementClaimField> = new Set([
  "claimant_name",
  "claimant_email",
]);

export function checklist(evaluations: readonly ReimbursementStepEvaluation[]) {
  const steps = evaluations.filter((entry) => entry.items.length > 0);
  const items = steps.flatMap((entry) => entry.items);
  return {
    steps,
    done: items.filter((item) => item.resolved).length,
    total: items.length,
  };
}

const DCS_CORRECTIONS = [
  [
    "Purpose",
    "Explain how each expense supports your research. Name the project for compute or subscriptions.",
  ],
  [
    "Payment proof",
    "Attach the itemized receipt showing payment and method. Redact unrelated statement details.",
  ],
  [
    "Travel",
    "Show that you traveled and include the final hotel folio for lodging. A booking alone is insufficient.",
  ],
  ["Transport", "Add pickup and drop-off locations for each ride."],
  ["Hospitality", "Add the meeting purpose and every attendee’s full name, title and affiliation."],
  [
    "Forms",
    "Check signatures, required workbook tabs, totals and currency conversions against the receipts.",
  ],
] as const;

const SUBMISSION_LABELS = {
  pending: "Waiting for the lab admin",
  approved: "Approved: ready to send to finance",
  returned: "Sent back by the lab admin",
} as const;

export function canSendDraft(claim: ReimbursementClaim): boolean {
  if (!claim.finished_at) {
    return false;
  }
  const route = claimRoute(claim);
  if (route === "concur") {
    return Boolean(claim.fields.concur_report_reference?.trim());
  }
  return route !== "ask" && claim.submission?.status === "approved";
}

function checkMark(item: ReimbursementStepItem): string {
  if (item.passes) {
    return "✓";
  }
  if (item.acknowledged) {
    return "!";
  }
  return item.resolved ? "✎" : "✗";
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
  /** Admin queue: the reason typed for sending each claim back, by claim id. */
  @state() private returnNotes: Record<string, string> = {};
  private request = 0;
  // Saves run one after another, so a later edit never lands before an earlier one.
  private saving: Promise<unknown> = Promise.resolve();

  static override styles = [
    skeletonStyles,
    css`
      :host {
        display: block;
        max-width: 1120px;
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
        grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr));
        gap: var(--space-3);
      }
      label.field {
        display: grid;
        gap: var(--space-1);
        font-size: var(--control-ui-text-sm);
      }
      summary {
        cursor: pointer;
      }
      details[open] > summary {
        margin-bottom: var(--space-2);
      }
      .handoff {
        display: grid;
        gap: var(--space-2);
        min-width: 0;
        overflow-wrap: anywhere;
      }
      .handoff input {
        min-width: 0;
      }
      .rows > li.queue-entry {
        gap: var(--space-3);
      }
      .correction {
        white-space: pre-line;
        overflow-wrap: anywhere;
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
      /* The step on the left, the claim's checklist on the right, divided by a hairline. */
      .layout {
        display: grid;
        grid-template-columns: minmax(0, 1fr) 17rem;
        gap: var(--space-6, 2rem);
        align-items: start;
      }
      .layout > aside {
        border-left: 1px solid var(--border);
        padding-left: var(--space-4);
        position: sticky;
        top: var(--space-4);
        display: grid;
        gap: var(--space-3);
        font-size: var(--control-ui-text-sm);
      }
      .layout > aside ol {
        margin: 0;
        padding: 0;
        list-style: none;
        display: grid;
        gap: var(--space-1);
      }
      .layout > aside li.open .mark {
        color: var(--danger);
      }
      .layout > aside li.todo,
      .layout > aside li.todo .mark {
        color: var(--muted);
      }
      .layout > aside li.ok .mark {
        color: var(--accent);
      }
      .layout > aside li.ok {
        color: var(--muted);
      }
      .layout > aside .mark {
        display: inline-block;
        width: 1.1em;
        font-weight: 600;
      }
      .layout > aside button.link {
        font-weight: 600;
        text-align: left;
      }
      @media (max-width: 900px) {
        .layout {
          grid-template-columns: 1fr;
        }
        .layout > aside {
          position: static;
          border-left: 0;
          padding-left: 0;
          border-top: 1px solid var(--border);
          padding-top: var(--space-4);
        }
      }
      /* Progress: a thin rule that fills, not a boxed bar. */
      .progress {
        display: grid;
        gap: var(--space-1);
      }
      .progress-track {
        height: 3px;
        background: var(--border);
        border-radius: 2px;
        overflow: hidden;
      }
      .progress-fill {
        height: 100%;
        background: var(--accent);
        transition: width 0.2s ease;
      }
      .status {
        font-weight: 600;
      }
      .status.pending {
        color: var(--muted);
      }
      .status.approved {
        color: var(--accent);
      }
      .status.returned {
        color: var(--danger);
      }
      .locked {
        color: var(--muted);
      }
      ol.plain {
        margin: 0;
        padding-left: 1.2rem;
        display: grid;
        gap: var(--space-1);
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
          this.notice =
            claimRoute(result.body.view.claim) === "ask"
              ? "Prepared. Ask DCS Finance how to file."
              : claimRoute(result.body.view.claim) === "concur"
                ? "Prepared. Request delegate review before submitting."
                : "Claim finished. Send it to the lab admin below.";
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

  /** Sends a finished claim to the lab admin's queue. Nothing goes to finance from here. */
  private async submit() {
    const view = this.view;
    if (!view) {
      return;
    }
    this.busy = true;
    try {
      await this.saving;
      const result = await api.submit(this.client, view.claim.id);
      if (!result.ok) {
        this.error = result.message;
        return;
      }
      this.error = "";
      this.notice = "Sent to the lab admin. You will see their answer here.";
      this.show(result.body, false);
    } finally {
      this.busy = false;
    }
  }

  /** Admin only: approve a queued claim, or send it back with the reason. */
  private async decide(entry: ReimbursementQueueEntry, decision: "approve" | "return") {
    const note = (this.returnNotes[entry.id] ?? "").trim();
    if (decision === "return" && !note) {
      this.error = "Say what the member has to fix before sending the claim back.";
      return;
    }
    if (decision === "return" && note.length > 1000) {
      this.error = "Shorten the correction note to 1,000 characters.";
      return;
    }
    this.busy = true;
    try {
      const result = await api.decide(this.client, entry.id, decision, note || undefined);
      if (!result.ok) {
        this.error = result.message;
        return;
      }
      this.error = "";
      this.notice =
        decision === "approve"
          ? `Approved "${entry.title}". The member can now send it to finance.`
          : `Sent "${entry.title}" back to ${entry.claimant_name}.`;
      const { [entry.id]: _dropped, ...rest } = this.returnNotes;
      this.returnNotes = rest;
      await this.loadOverview();
    } finally {
      this.busy = false;
    }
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
        <adminbot-reimbursement-guide></adminbot-reimbursement-guide>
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
                      >${claim.submission
                        ? SUBMISSION_LABELS[claim.submission]
                        : claim.finished_at
                          ? `Finished ${day(claim.finished_at)}`
                          : `Step ${stepNumber(claim.current_step)} of ${STEP_COUNT}: ${reimbursementStep(claim.current_step).title}`}</span
                    >
                  </div>
                  <span class="muted">Last changed ${day(claim.updated_at)}</span>
                </li>`,
              )}
            </ul>`}
      </section>
      ${overview.admin ? this.renderQueue(overview.queue ?? []) : nothing}
      ${overview.admin
        ? html`<adminbot-reimbursement-library
            .baseUrl=${this.baseUrl}
            .sessionToken=${this.sessionToken}
          ></adminbot-reimbursement-library>`
        : nothing}`;
  }

  private hasCorrections(entry: ReimbursementQueueEntry) {
    return entry.funder === "DCS" && Boolean(this.returnNotes[entry.id]?.trim());
  }

  private renderQueue(queue: readonly ReimbursementQueueEntry[]) {
    return html`<section data-testid="reimbursement-queue">
      <h2>Waiting for you</h2>
      ${queue.length === 0
        ? html`<p class="muted">No claims are waiting for an admin.</p>`
        : html`<ul class="rows">
            ${queue.map(
              (entry) => html`<li class="queue-entry">
                <div class="head">
                  <button type="button" class="link" @click=${() => void this.openClaim(entry.id)}>
                    ${entry.title}
                  </button>
                  <span class="muted"
                    >${entry.claimant_name}${entry.funder ? ` · ${entry.funder}` : ""} · submitted
                    ${day(entry.submitted_at)}</span
                  >
                </div>
                ${entry.funder === "DCS"
                  ? html`<details>
                      <summary>Add common corrections</summary>
                      <div class="segmented">
                        ${DCS_CORRECTIONS.map(
                          ([label, text]) => html`<button
                            type="button"
                            ?disabled=${this.busy || this.returnNotes[entry.id]?.includes(text)}
                            @click=${() => {
                              this.error = "";
                              this.returnNotes = {
                                ...this.returnNotes,
                                [entry.id]: [this.returnNotes[entry.id]?.trim(), text]
                                  .filter(Boolean)
                                  .join("\n"),
                              };
                            }}
                          >
                            ${label}
                          </button>`,
                        )}
                      </div>
                    </details>`
                  : nothing}
                <label class="field">
                  <span class="muted">Reason, if you send it back</span>
                  <textarea
                    rows=${this.returnNotes[entry.id] ? 5 : 2}
                    aria-label="Reason for sending ${entry.title} back"
                    .value=${live(this.returnNotes[entry.id] ?? "")}
                    @input=${(event: Event) => {
                      this.returnNotes = {
                        ...this.returnNotes,
                        [entry.id]: (event.target as HTMLTextAreaElement).value,
                      };
                    }}
                  ></textarea>
                </label>
                <div class="actions">
                  <button
                    type="button"
                    class=${this.hasCorrections(entry) ? "" : "primary"}
                    data-testid="reimbursement-approve"
                    ?disabled=${this.busy || this.hasCorrections(entry)}
                    @click=${() => void this.decide(entry, "approve")}
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    class=${this.hasCorrections(entry) ? "primary" : ""}
                    data-testid="reimbursement-return"
                    ?disabled=${this.busy}
                    @click=${() => void this.decide(entry, "return")}
                  >
                    Send back
                  </button>
                  ${this.hasCorrections(entry)
                    ? html`<button
                        type="button"
                        class="link"
                        ?disabled=${this.busy}
                        @click=${() => {
                          this.returnNotes = { ...this.returnNotes, [entry.id]: "" };
                        }}
                      >
                        Clear note
                      </button>`
                    : nothing}
                </div>
              </li>`,
            )}
          </ul>`}
    </section>`;
  }

  private renderChecklist(view: ReimbursementClaimView) {
    const list = checklist(view.evaluations);
    const reachedUpTo = stepNumber(view.claim.current_step);
    return html`<aside aria-label="Checklist for this claim" data-testid="reimbursement-checklist">
      <div>
        <h3>Checklist</h3>
        <p class="muted">${list.done} of ${list.total} done</p>
      </div>
      ${list.steps.map(
        (entry) => html`<div>
          <button type="button" class="link" @click=${() => this.goTo(entry.step)}>
            ${reimbursementStep(entry.step).title}
          </button>
          <ol>
            ${entry.items.map((item) => {
              // A step the member has not reached yet is still to do, not wrong: no red cross.
              const ahead =
                !item.resolved &&
                !view.claim.confirmed.includes(entry.step) &&
                stepNumber(entry.step) > reachedUpTo;
              return html`<li class=${item.resolved ? "ok" : ahead ? "todo" : "open"}>
                <span class="mark" aria-hidden="true">${ahead ? "○" : checkMark(item)}</span
                >${item.title}
              </li>`;
            })}
          </ol>
        </div>`,
      )}
    </aside>`;
  }

  private renderProgress(view: ReimbursementClaimView) {
    const confirmed = view.claim.confirmed.length;
    const width = Math.round((confirmed / STEP_COUNT) * 100);
    return html`<div class="progress" data-testid="reimbursement-progress">
      <span class="muted"
        >Step ${stepNumber(this.shown)} of ${STEP_COUNT} · ${confirmed} of ${STEP_COUNT} steps
        confirmed</span
      >
      <div
        class="progress-track"
        role="progressbar"
        aria-label="Steps confirmed"
        aria-valuemin="0"
        aria-valuemax=${STEP_COUNT}
        aria-valuenow=${confirmed}
      >
        <div class="progress-fill" style="width: ${width}%"></div>
      </div>
    </div>`;
  }

  private renderClaim(view: ReimbursementClaimView) {
    const claim = view.claim;
    const method = filingMethod(claim);
    const needsRegion =
      claim.funder === "DCS" && claim.claimant_route === "external" && !claim.fields.dcs_region;
    const step = reimbursementStep(this.shown);
    const evaluation = view.evaluations.find((entry) => entry.step === this.shown);
    return html`<div class="layout">
      <section>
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
        ${this.renderProgress(view)}
        <div>
          <h2 data-testid="reimbursement-step-title">${step.title}</h2>
          <p class="muted">
            ${this.shown === "review" && method === "concur"
              ? "Check your report before requesting delegate review."
              : step.intro}
          </p>
        </div>
        ${this.shown === "funder" ? this.renderFunder(claim.funder) : nothing}
        ${claim.funder === "DCS"
          ? html`<adminbot-reimbursement-guide
              .route=${method === "standard" ||
              !claim.claimant_route ||
              needsRegion ||
              !claim.fields.currency
                ? undefined
                : method}
            ></adminbot-reimbursement-guide>`
          : nothing}
        ${this.shown === "claimant" && claim.funder === "DCS" ? this.renderRoute(claim) : nothing}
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
          ${this.shown === "claimant" && needsRegion
            ? html`<span class="muted">Choose your location to continue.</span>`
            : this.shown === "review" && method === "ask"
              ? html`<button
                  type="button"
                  class="primary"
                  @click=${() =>
                    this.goTo(needsRegion || !claim.claimant_route ? "claimant" : "trip")}
                >
                  ${needsRegion || !claim.claimant_route
                    ? "Check claimant details"
                    : "Check payout currency"}
                </button>`
              : this.shown === "review" && claim.finished_at
                ? nothing
                : html`<button
                    type="button"
                    class="primary"
                    data-testid="reimbursement-confirm"
                    ?disabled=${this.busy}
                    @click=${() => void this.confirm()}
                  >
                    ${this.shown === "review"
                      ? "Everything is correct"
                      : "Is this correct? Yes, next"}
                  </button>`}
          ${evaluation && !evaluation.can_confirm
            ? html`<span class="muted">${checksLeft(evaluation)}</span>`
            : nothing}
        </div>
      </section>
      ${this.renderChecklist(view)}
    </div>`;
  }

  private renderRoute(claim: ReimbursementClaim) {
    return html`<div class="question">
      <span
        >Are you on University of Toronto payroll? If your affiliation is unclear, ask DCS Finance
        before choosing.</span
      >
      <span class="muted" data-testid="reimbursement-route-hint">${CLAIMANT_ROUTE_HINT}</span>
      <span class="segmented" role="group" aria-label="Internal or external claimant">
        ${(
          [
            ["internal", "Yes, internal"],
            ["external", "No, external"],
          ] as const
        ).map(
          ([route, label]) => html`<button
            type="button"
            data-testid="reimbursement-route-${route}"
            aria-pressed=${claim.claimant_route === route ? "true" : "false"}
            @click=${() => void this.save({ claimant_route: route })}
          >
            ${label}
          </button>`,
        )}
      </span>
      ${claim.claimant_route === "external"
        ? regionPicker(
            claim.fields.dcs_region ?? "",
            (value) => void this.save({ fields: { dcs_region: value } }),
          )
        : nothing}
      ${claim.claimant_route &&
      claim.fields.currency &&
      (claim.claimant_route !== "external" || claim.fields.dcs_region)
        ? html`<div role="status">
            ${routeAdvice(
              dcsRoute(claim.claimant_route, claim.fields.currency, claim.fields.dcs_region),
              false,
            )}
          </div>`
        : nothing}
    </div>`;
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
      ${step.fields.map(({ field, label }) =>
        LOCKED_FIELDS.has(field)
          ? html`<div class="field">
              <span>${label}</span>
              <span class="locked" data-testid="reimbursement-locked-${field}"
                >${view.claim.fields[field] || "Not on your profile yet"}</span
              >
            </div>`
          : html`<label class="field">
              ${field === "currency" && view.claim.funder === "DCS"
                ? "Requested payout currency (e.g. CAD)"
                : label}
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
    const route = claimRoute(view.claim);
    if (
      this.shown === "claimant" &&
      view.claim.funder === "DCS" &&
      (!view.claim.claimant_route ||
        (view.claim.claimant_route === "external" && !view.claim.fields.dcs_region))
    ) {
      return nothing;
    }
    const questions = visibleQuestions(this.shown, view.claim.expenses, view.claim.funder).filter(
      (q) =>
        q.flag !== "payment_by_wire" ||
        route === "wire-or-cheque" ||
        route === "ask" ||
        view.claim.answers.payment_by_wire === undefined,
    );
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
      ${expense.receipt_missing
        ? nothing
        : html`<input
            aria-label="Receipt file name"
            placeholder="Receipt file name, as you will attach it"
            .value=${live(expense.receipt_name)}
            @change=${text("receipt_name")}
          />`}
      ${expense.category === "transport"
        ? html`<div class="fields">
            <input
              aria-label="Pickup location"
              placeholder="Pickup location"
              .value=${live(expense.pickup ?? "")}
              @change=${text("pickup")}
            />
            <input
              aria-label="Drop-off location"
              placeholder="Drop-off location"
              .value=${live(expense.dropoff ?? "")}
              @change=${text("dropoff")}
            />
          </div>`
        : nothing}
      <div class="ticks">
        <label>
          <input
            type="checkbox"
            data-testid="reimbursement-no-receipt"
            .checked=${live(expense.receipt_missing === true)}
            @change=${(event: Event) =>
              this.updateExpense(expense.id, {
                receipt_missing: (event.target as HTMLInputElement).checked,
              })}
          />
          I have no receipt for this
        </label>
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
        ><span class="mark">${checkMark(item)}</span> ${item.title}
        ${item.rule_id ? html`<span class="muted">${item.rule_id}</span>` : nothing}</span
      >
      ${open ? html`<span class="muted">${item.detail}</span><span>${item.remedy}</span>` : nothing}
      ${answer && (item.kind === "rule" || item.kind === "receipt")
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
      ${item.acknowledgeable
        ? html`<label class="ticks"
            ><span
              ><input
                type="checkbox"
                data-testid="reimbursement-accept-warning"
                .checked=${live(view.claim.acknowledged[item.key] === true)}
                @change=${(event: Event) =>
                  void this.save({
                    acknowledged: { [item.key]: (event.target as HTMLInputElement).checked },
                  })}
              />
              I have read this warning and will follow it</span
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
            ><span class="muted"
              >Explain any exception for Finance. Include it in your report or email.</span
            >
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
    const claim = view.claim;
    const route = filingMethod(claim);
    if (route === "ask") {
      return html`<p>
        ${!claim.claimant_route || (claim.claimant_route === "external" && !claim.fields.dcs_region)
          ? "Complete your claimant details to see how to file."
          : !claim.fields.currency
            ? "Enter the currency you want to receive."
            : routeAdvice(route)}
        Nothing has been sent.
      </p>`;
    }
    const concur = route === "concur";
    return html`<div>
        ${view.justifications.length
          ? html`<h3>
              ${concur ? "Include these explanations in Concur" : "Notes going to finance"}
            </h3>`
          : nothing}
        ${view.justifications.length === 0
          ? nothing
          : html`<ul class="rows">
              ${view.justifications.map(
                (entry) => html`<li>
                  <span>${entry.check}${entry.rule_id ? ` (${entry.rule_id})` : ""}</span>
                  <span class="muted">${entry.text}</span>
                </li>`,
              )}
            </ul>`}
        <p class="muted" data-testid="reimbursement-not-approval">
          Passing AdminBot's checks is not finance approval. Finance decides once they have the
          claim.
        </p>
      </div>
      ${route !== "standard" && !concur
        ? html`<div>${routeAdvice(route, claim.submission?.status === "approved")}</div>`
        : nothing}
      ${claim.finished_at
        ? concur
          ? this.renderConcur(view)
          : this.renderSubmission(view)
        : html`<p class="muted">
            When everything above is right, press "Everything is correct".
            ${concur
              ? "Then request delegate review before you submit in Concur."
              : "You can then send it to the lab admin, who checks it before it goes to finance."}
          </p>`}
      ${route === "standard" ||
      (claim.finished_at && (concur || claim.submission?.status === "approved"))
        ? this.renderEmail(view)
        : nothing}`;
  }

  private renderSubmission(view: ReimbursementClaimView) {
    const submission = view.claim.submission;
    const canSubmit = !submission || submission.status === "returned";
    return html`<div data-testid="reimbursement-submission">
      <h3>Lab admin</h3>
      ${submission
        ? html`<p>
              <span class="status ${submission.status}" data-testid="reimbursement-status"
                >${SUBMISSION_LABELS[submission.status]}</span
              >
              <span class="muted">
                ·
                ${submission.decided_at
                  ? `decided ${day(submission.decided_at)}`
                  : `submitted ${day(submission.submitted_at)}`}</span
              >
            </p>
            ${submission.note
              ? html`<p>
                  Their reason:
                  <span class="correction" data-testid="reimbursement-return-note"
                    >${submission.note}</span
                  >
                </p>`
              : nothing}
            ${submission.status === "returned"
              ? html`<p class="muted">
                  Fix what they asked on the step it concerns and confirm it again, then submit
                  again.
                </p>`
              : nothing}`
        : html`<p class="muted">
            Send the claim to the lab admin. They check it, then you send it to finance.
          </p>`}
      ${canSubmit
        ? html`<div class="actions">
            <button
              type="button"
              class="primary"
              data-testid="reimbursement-submit"
              ?disabled=${this.busy}
              @click=${() => void this.submit()}
            >
              ${submission ? "Submit again" : "Submit to the lab admin"}
            </button>
          </div>`
        : nothing}
    </div>`;
  }

  private renderConcur(view: ReimbursementClaimView) {
    return html`<div class="handoff" data-testid="reimbursement-concur">
      <h3>Prepare for Concur review</h3>
      <ol class="plain">
        ${CONCUR_STEPS.map((line) => html`<li>${line}</li>`)}
      </ol>
      <label class="field">
        Concur report reference
        <input
          data-testid="reimbursement-concur-reference"
          .value=${live(view.claim.fields.concur_report_reference ?? "")}
          @change=${(event: Event) =>
            void this.save({
              fields: { concur_report_reference: (event.target as HTMLInputElement).value },
            })}
        />
      </label>
    </div>`;
  }

  private renderEmail(view: ReimbursementClaimView) {
    const draft = view.draft;
    const ready = canSendDraft(view.claim);
    return html`<div class="handoff">
      <h3>
        ${claimRoute(view.claim) === "concur" ? "Request delegate review" : "Email to finance"}
      </h3>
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
      ${ready
        ? html`<div class="actions">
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
              ${claimRoute(view.claim) === "concur"
                ? "Check the reference and purpose, then send the review request yourself. Wait for Finance before submitting."
                : "Check the email, attach the signed forms and receipts, then send it yourself."}
            </p>`
        : html`<p class="muted" data-testid="reimbursement-draft-locked">
            ${claimRoute(view.claim) === "concur"
              ? "Enter your report reference to open the review email."
              : "The email opens here once the lab admin approves the claim."}
          </p>`}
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
