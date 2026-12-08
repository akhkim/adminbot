// Admin only: what every member's reimbursement steps draw on, and who uses them.
//
// - Approved examples: receipts finance accepted, tagged by category, shown on that step.
// - Returned reasons: why finance sent a receipt back, shown as a check on that step.
// - The finance address the email link is addressed to. Blank until set; nothing is hardcoded.
// - Usage: who started a claim, how far each got, and where claims stop.
//
// The service refuses every change here to anyone but an admin in their own session; this page is
// only drawn for admins so members are not offered buttons that would answer 403.
import { css, html, LitElement, nothing, type PropertyValues } from "lit";
import { property, state } from "lit/decorators.js";
import {
  REIMBURSEMENT_EXPENSE_CATEGORIES,
  type ReimbursementExpenseCategory,
  type ReimbursementLibrary,
  type ReimbursementStepId,
  type ReimbursementUsageReport,
} from "../../../../../extensions/adminbot/src/contracts/reimbursement-steps.js";
import { reimbursementStep } from "../../../../../extensions/adminbot/src/workflows/reimbursements/steps.js";
import {
  fileToBase64,
  openApprovedExample,
  reimbursementStepsApi as api,
  type StepsClient,
} from "../api/reimbursement-steps.ts";

const CATEGORY_LABEL: Record<ReimbursementExpenseCategory, string> = {
  flights: "Flights and rail",
  hotel: "Hotel",
  transport: "Local transport",
  meals: "Meals",
  registration: "Registration",
};

const ACCEPTED_TYPES = ["application/pdf", "image/png", "image/jpeg"];

/** The share of claims that reached one step but not the next: where people give up. */
export function funnelDrops(
  report: ReimbursementUsageReport,
): Array<{ step: ReimbursementStepId; reached: number; lost: number }> {
  return report.funnel.map((row, index) => {
    const next = report.funnel[index + 1];
    return {
      step: row.step,
      reached: row.claims,
      lost: next ? Math.max(row.claims - next.claims, 0) : 0,
    };
  });
}

export class ReimbursementLibraryView extends LitElement {
  @property() baseUrl = "";
  @property() sessionToken = "";
  @state() private library: ReimbursementLibrary | null = null;
  @state() private usage: ReimbursementUsageReport | null = null;
  @state() private error = "";
  @state() private saved = "";
  @state() private uploading = false;
  private request = 0;

  static override styles = css`
    :host {
      display: block;
      color: var(--text);
    }
    section {
      display: grid;
      gap: var(--space-3);
      padding: var(--space-4) 0;
      border-top: 1px solid var(--border);
    }
    h2 {
      margin: 0;
      font-size: 17px;
      font-weight: 600;
    }
    h3 {
      margin: 0;
      font-size: 14px;
      font-weight: 600;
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
    button {
      cursor: pointer;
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
    ul {
      list-style: none;
      margin: 0;
      padding: 0;
    }
    .rows > li {
      border-bottom: 1px solid var(--border);
      padding: var(--space-2) 0;
      display: flex;
      flex-wrap: wrap;
      gap: var(--space-2);
      align-items: baseline;
      justify-content: space-between;
    }
    .rows > li:last-child {
      border-bottom: 0;
    }
    form {
      display: flex;
      flex-wrap: wrap;
      gap: var(--space-2);
      align-items: center;
    }
    form input[type="text"],
    form input[type="email"] {
      flex: 1 1 14rem;
    }
    details > summary {
      cursor: pointer;
      font-weight: 600;
    }
    table {
      border-collapse: collapse;
      width: 100%;
      font-size: var(--control-ui-text-sm);
    }
    th,
    td {
      text-align: left;
      padding: var(--space-1) var(--space-2) var(--space-1) 0;
      border-bottom: 1px solid var(--border);
    }
    th {
      color: var(--muted);
      font-weight: 500;
    }
    .bar {
      display: inline-block;
      height: 6px;
      border-radius: 3px;
      background: var(--accent);
      vertical-align: middle;
    }
    :focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: 3px;
    }
  `;

  private get client(): StepsClient {
    return { baseUrl: this.baseUrl.replace(/\/+$/u, ""), token: this.sessionToken };
  }

  protected override willUpdate(changed: PropertyValues) {
    if (changed.has("sessionToken") || changed.has("baseUrl")) {
      this.library = null;
      this.usage = null;
      void this.load();
    }
  }

  override disconnectedCallback() {
    this.request += 1;
    super.disconnectedCallback();
  }

  private async load() {
    const request = ++this.request;
    if (!this.sessionToken) {
      return;
    }
    const [library, usage] = await Promise.all([api.library(this.client), api.usage(this.client)]);
    if (request !== this.request) {
      return;
    }
    this.error = !library.ok ? library.message : !usage.ok ? usage.message : "";
    if (library.ok) {
      this.library = library.body;
    }
    if (usage.ok) {
      this.usage = usage.body;
    }
  }

  private async upload(event: SubmitEvent) {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const data = new FormData(form);
    const file = data.get("file");
    if (!(file instanceof File) || file.size === 0) {
      this.error = "Choose a PDF, PNG or JPEG receipt.";
      return;
    }
    if (!ACCEPTED_TYPES.includes(file.type)) {
      this.error = "Only PDF, PNG or JPEG receipts can be added.";
      return;
    }
    this.uploading = true;
    try {
      const result = await api.uploadExample(this.client, {
        category: String(data.get("category")),
        title: String(data.get("title") ?? "").trim() || file.name,
        note: String(data.get("note") ?? "").trim(),
        filename: file.name,
        content_type: file.type,
        data: await fileToBase64(file),
      });
      if (!result.ok) {
        this.error = result.message;
        return;
      }
      this.error = "";
      form.reset();
      await this.load();
    } finally {
      this.uploading = false;
    }
  }

  private async addReason(event: SubmitEvent) {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const data = new FormData(form);
    const result = await api.addReturnReason(this.client, {
      category: String(data.get("category")),
      reason: String(data.get("reason") ?? "").trim(),
    });
    if (!result.ok) {
      this.error = result.message;
      return;
    }
    this.error = "";
    form.reset();
    await this.load();
  }

  private async saveEmail(event: SubmitEvent) {
    event.preventDefault();
    const data = new FormData(event.currentTarget as HTMLFormElement);
    const result = await api.saveConfig(this.client, {
      finance_email: String(data.get("finance_email") ?? "").trim(),
    });
    if (!result.ok) {
      this.error = result.message;
      this.saved = "";
      return;
    }
    this.error = "";
    this.saved = result.body.finance_email ? "Saved." : "Cleared.";
    await this.load();
  }

  private async removeEntry(kind: "example" | "reason", id: string) {
    if (
      !window.confirm(kind === "example" ? "Remove this example?" : "Remove this returned reason?")
    ) {
      return;
    }
    const result =
      kind === "example"
        ? await api.deleteExample(this.client, id)
        : await api.deleteReturnReason(this.client, id);
    if (!result.ok) {
      this.error = result.message;
      return;
    }
    await this.load();
  }

  private categorySelect() {
    return html`<select name="category" aria-label="Category">
      ${REIMBURSEMENT_EXPENSE_CATEGORIES.map(
        (category) => html`<option value=${category}>${CATEGORY_LABEL[category]}</option>`,
      )}
    </select>`;
  }

  override render() {
    const library = this.library;
    return html`<section data-testid="reimbursement-library">
      <h2>Reimbursement setup</h2>
      ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
      ${library ? this.renderLibrary(library) : html`<p class="muted">Loading…</p>`}
      ${this.usage ? this.renderUsage(this.usage) : nothing}
    </section>`;
  }

  private renderLibrary(library: ReimbursementLibrary) {
    return html`
      <details ?open=${!library.config.finance_email}>
        <summary>Finance address</summary>
        <form @submit=${(event: SubmitEvent) => void this.saveEmail(event)}>
          <input
            type="email"
            name="finance_email"
            aria-label="Finance address"
            placeholder="Where members' emails are addressed"
            .value=${library.config.finance_email}
          />
          <button type="submit">Save</button>
          ${this.saved ? html`<span class="muted">${this.saved}</span>` : nothing}
        </form>
        ${library.config.finance_email
          ? nothing
          : html`<p class="muted">Not set: members' emails open with no recipient.</p>`}
      </details>
      <details>
        <summary>Approved examples (${library.examples.length})</summary>
        ${library.examples.length === 0
          ? html`<p class="muted">No examples yet. Add a receipt finance accepted.</p>`
          : html`<ul class="rows" data-testid="reimbursement-examples">
              ${library.examples.map(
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
                  <span class="muted"
                    >${CATEGORY_LABEL[example.category]} · ${example.uploaded_by}</span
                  >
                  <button
                    type="button"
                    class="link danger"
                    @click=${() => void this.removeEntry("example", example.id)}
                  >
                    Remove
                  </button>
                </li>`,
              )}
            </ul>`}
        <form @submit=${(event: SubmitEvent) => void this.upload(event)}>
          ${this.categorySelect()}
          <input type="text" name="title" aria-label="Title" placeholder="Title" />
          <input
            type="text"
            name="note"
            aria-label="Why it passed"
            placeholder="Why it passed (optional)"
          />
          <input
            type="file"
            name="file"
            accept=${ACCEPTED_TYPES.join(",")}
            aria-label="Receipt file"
          />
          <button type="submit" ?disabled=${this.uploading}>Add example</button>
        </form>
      </details>
      <details>
        <summary>Returned reasons (${library.return_reasons.length})</summary>
        ${library.return_reasons.length === 0
          ? html`<p class="muted">None recorded. Add one when finance sends a receipt back.</p>`
          : html`<ul class="rows" data-testid="reimbursement-reasons">
              ${library.return_reasons.map(
                (reason) => html`<li>
                  <span>${reason.reason}</span>
                  <span class="muted">${CATEGORY_LABEL[reason.category]}</span>
                  <button
                    type="button"
                    class="link danger"
                    @click=${() => void this.removeEntry("reason", reason.id)}
                  >
                    Remove
                  </button>
                </li>`,
              )}
            </ul>`}
        <form @submit=${(event: SubmitEvent) => void this.addReason(event)}>
          ${this.categorySelect()}
          <input
            type="text"
            name="reason"
            aria-label="Reason"
            placeholder="What finance said was wrong"
            required
          />
          <button type="submit">Add reason</button>
        </form>
      </details>
    `;
  }

  private renderUsage(report: ReimbursementUsageReport) {
    const top = Math.max(1, ...report.funnel.map((row) => row.claims));
    return html`<details data-testid="reimbursement-usage">
      <summary>
        Usage · ${report.claims_started} started · ${report.claims_finished} finished ·
        ${report.drafts_opened} emails opened
      </summary>
      ${report.claims_started === 0
        ? html`<p class="muted">Nobody has started a claim yet.</p>`
        : html`<h3>Where claims stop</h3>
            <table>
              <thead>
                <tr>
                  <th>Step</th>
                  <th>Reached</th>
                  <th>Stopped here</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                ${funnelDrops(report).map(
                  (row) => html`<tr>
                    <td>${reimbursementStep(row.step).title}</td>
                    <td>${row.reached}</td>
                    <td>${row.lost || ""}</td>
                    <td>
                      <span
                        class="bar"
                        style="width:${Math.round((row.reached / top) * 120)}px"
                      ></span>
                    </td>
                  </tr>`,
                )}
              </tbody>
            </table>
            <h3>Members</h3>
            <table>
              <thead>
                <tr>
                  <th>Member</th>
                  <th>Started</th>
                  <th>Finished</th>
                  <th>Furthest</th>
                  <th>Last used</th>
                </tr>
              </thead>
              <tbody>
                ${report.members.map(
                  (row) => html`<tr>
                    <td>${row.member_name}</td>
                    <td>${row.claims_started}</td>
                    <td>${row.claims_finished}</td>
                    <td>${row.furthest_step ? reimbursementStep(row.furthest_step).title : ""}</td>
                    <td>${row.last_seen_at.slice(0, 10)}</td>
                  </tr>`,
                )}
              </tbody>
            </table>`}
    </details>`;
  }
}

if (!customElements.get("adminbot-reimbursement-library")) {
  customElements.define("adminbot-reimbursement-library", ReimbursementLibraryView);
}
