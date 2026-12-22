import { css, html, LitElement, nothing } from "lit";
import { property, state } from "lit/decorators.js";
import {
  CONCUR_STEPS,
  dcsRoute,
  type ReimbursementClaimantRoute,
} from "../../../../../extensions/adminbot/src/contracts/reimbursement-steps.js";

export function routeAdvice(route: ReturnType<typeof dcsRoute>, showSteps = true) {
  if (route === "ask") {
    return html`<strong>Ask DCS Finance before filing.</strong> Confirm your status, location and
      requested currency.`;
  }
  if (route === "concur") {
    return html`<strong>Concur · CAD direct deposit</strong> ${showSteps
        ? html`<ol>
            ${CONCUR_STEPS.map((line) => html`<li>${line}</li>`)}
          </ol>`
        : "Request delegate review before you submit."}`;
  }
  if (!showSteps) {
    return html`<strong
        >${route === "cheque"
          ? "Cheque"
          : route === "wire"
            ? "Wire transfer"
            : "Wire or mailed cheque"}</strong
      >
      · Email the signed DCS Expense Form and supporting documents after review.`;
  }
  return html`<strong
      >${route === "cheque"
        ? "Email for a cheque"
        : route === "wire"
          ? "Email for a wire transfer"
          : "Choose a wire or mailed cheque"}</strong
    >
    <p>
      Email DCS Finance the signed DCS Expense Form and supporting documents. Include purpose,
      dates, total, original and requested currencies and an attachment list. Use email instead of
      SharePoint.
    </p>
    ${route !== "cheque"
      ? html`<p>
          ${route === "wire-or-cheque"
            ? "For a mailed CAD or USD cheque, skip the wire form. "
            : ""}For
          a wire, confirm the account accepts the currency. Complete only Payee and Bank on the wire
          form. Send it only through Finance’s designated channel. Keep banking details out of
          AdminBot.
        </p>`
      : nothing}`;
}

export function regionPicker(region: string, change: (value: string) => void) {
  return html`<label
    >Your location
    <select
      .value=${region}
      @change=${(event: Event) => change((event.target as HTMLSelectElement).value)}
    >
      <option value="">Choose location</option>
      <option value="ca-us">Canada or US</option>
      <option value="outside">Outside Canada and US</option>
    </select></label
  >`;
}

// The explainer is local to the page. Trying a route never edits a claim.
class ReimbursementGuide extends LitElement {
  static override styles = css`
    :host {
      display: block;
      font-size: var(--control-ui-text-sm, 14px);
      line-height: 1.5;
      overflow-wrap: anywhere;
      margin-block: var(--space-3);
    }
    summary {
      cursor: pointer;
      font-weight: 600;
      padding-block: var(--space-2);
    }
    details details {
      border-top: 1px solid var(--border);
    }
    label {
      display: grid;
      gap: var(--space-1);
      min-width: 0;
    }
    .choices {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 190px), 1fr));
      gap: var(--space-3);
      margin-block: var(--space-2);
    }
    select {
      background: transparent;
      color: inherit;
      font: inherit;
      border: 1px solid var(--input);
      border-radius: var(--radius-md);
      padding: 8px;
      min-width: 0;
      width: 100%;
    }
    option {
      background: var(--bg);
      color: var(--text);
    }
    p,
    ul,
    ol {
      margin-block: var(--space-2);
    }
    ul,
    ol {
      padding-inline-start: 1.4em;
    }
    li + li {
      margin-top: var(--space-1);
    }
    a {
      color: inherit;
    }
  `;
  @property({ attribute: false }) route?: ReturnType<typeof dcsRoute>;
  @state() private status: ReimbursementClaimantRoute | "card" | "unknown" | "" = "";
  @state() private currency = "";
  @state() private region = "";

  private result() {
    const status = this.status;
    if (!status) {
      return nothing;
    }
    if (status === "card") {
      return html`<strong>Keep lab charges out of your personal claim.</strong>
        <p>
          Give receipts to the cardholder. PCard covers small goods and services such as supplies
          and memberships. T&amp;H covers university travel and hospitality such as flights, hotels
          and catering. Neither covers personal spending.
        </p>`;
    }
    if (status === "unknown") {
      return routeAdvice("ask");
    }
    if (!this.currency || (status === "external" && !this.region)) {
      return nothing;
    }
    return routeAdvice(dcsRoute(status, this.currency, this.region));
  }
  override render() {
    return html`<details>
      <summary>
        ${this.route ? "UofT DCS guide · Your claim" : "UofT DCS guide · Find your filing route"}
      </summary>
      <p>Get supervisor approval before spending. Confirm the fund, limit and deadline.</p>
      ${this.route
        ? routeAdvice(this.route)
        : html`<div class="choices">
              <label
                >Who paid?
                <select
                  .value=${this.status}
                  @change=${(event: Event) => {
                    this.status = (event.target as HTMLSelectElement).value as typeof this.status;
                    this.region = "";
                    this.currency = "";
                  }}
                >
                  <option value="">Choose payer</option>
                  <option value="internal">Me, on UofT payroll</option>
                  <option value="external">Me, external</option>
                  <option value="card">Lab card</option>
                  <option value="unknown">Unsure or someone else</option>
                </select></label
              >
              ${this.status === "external"
                ? regionPicker(this.region, (value) => {
                    this.region = value;
                  })
                : nothing}
              ${this.status === "internal" || this.status === "external"
                ? html`<label
                    >Requested payout
                    <select
                      .value=${this.currency}
                      @change=${(event: Event) => {
                        this.currency = (event.target as HTMLSelectElement).value;
                      }}
                    >
                      <option value="">Choose currency</option>
                      <option>CAD</option>
                      <option>USD</option>
                      <option value="other">Other currency</option>
                    </select></label
                  >`
                : nothing}
            </div>
            <div role="status">${this.result()}</div>`}
      <details>
        <summary>Before booking travel</summary>
        <ul>
          <li>
            Register before the early bird deadline and keep the receipt. Check group lodging first.
            Get approval for separate lodging.
          </li>
          <li>
            For personal days, a different departure city, indirect travel or a non-lab roommate,
            get advance approval. Save one full same-day comparison from home for business dates
            only. Match economy fare, meals, baggage and hotel conditions. A list of fares won’t do.
          </li>
          <li>Check refund terms for visa or schedule changes. Don’t claim unused flights.</li>
        </ul>
      </details>
      <details>
        <summary>Receipts and common mistakes</summary>
        <ul>
          <li>
            Explain the research purpose overall and for each charge. Name the project for compute
            or subscriptions.
          </li>
          <li>
            Keep original itemized receipts with payer, payment and method. For Amazon use Your
            Orders → Invoice → Printable Order Summary. If a statement is needed, redact unrelated
            details and include only the relevant page.
          </li>
          <li>
            Show travel dates, route, boarding passes and the final hotel folio. A reservation alone
            cannot prove a stay. For a missing boarding pass, check the expense checklist below
            before contacting Finance.
          </li>
          <li>
            Give pickup and drop-off points. For hospitality include meeting purpose, event approval
            and every attendee’s full name, title and affiliation. For group meals, the most senior
            person present pays.
          </li>
          <li>
            Claim your own costs. Don’t book major purchases like flights for others. Explain shared
            costs and overlapping funding. For rare guest exceptions ask Finance and retain proof
            you repaid the guest. Keep that proof on file unless Finance requests it.
          </li>
        </ul>
      </details>
      <details>
        <summary>Final check and follow-up</summary>
        <p>
          Check dates, descriptions, amounts, totals and conversions against receipts. Use current
          DCS forms. Itemize the Trip Summary by category. Complete required tabs and signatures,
          clear unused sections and remove duplicates.
        </p>
        <p>
          Prepared means ready to review. Submitting or emailing a claim doesn’t mean Finance
          approved or paid it. Keep corrections in the same thread.
        </p>
        <p>
          Check the
          <a
            href="https://finance.utoronto.ca/expense-reimbursement-checklist-template/"
            target="_blank"
            rel="noreferrer"
            >expense checklist</a
          >
          and
          <a
            href="https://finance.utoronto.ca/policies/gtfm/travel-and-other-reimbursable-expenses/travel-and-other-reimbursable-expenses-policies-and-guidelines/"
            target="_blank"
            rel="noreferrer"
            >travel policy</a
          >. Ask DCS Finance about exceptions or uncertain eligibility.
        </p>
      </details>
    </details>`;
  }
}
if (!customElements.get("adminbot-reimbursement-guide")) {
  customElements.define("adminbot-reimbursement-guide", ReimbursementGuide);
}
