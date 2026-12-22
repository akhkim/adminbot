import { css, html, LitElement, nothing } from "lit";
import { property, state } from "lit/decorators.js";

export type ArrReport = {
  arr?: { nonA4: number[]; lineNumbers: boolean; revisionHeading: boolean };
  findings: { status: string; author_list_unverified?: boolean }[];
};

// Mounted per manuscript. No contributor details or revision file leave the browser.
export class ArrPreflight extends LitElement {
  @property({ attribute: false }) manuscript!: File;
  @property({ attribute: false }) report?: ArrReport;
  @state() private profile = "";
  @state() private nominated = false;
  @state() private registered = false;
  @state() private kind = "";
  @state() private revision = "";
  @state() private template = false;
  @state() private reviewed = false;
  private attempt = 0;

  static override styles = css`
    :host {
      display: block;
      margin-block: 16px;
      line-height: 1.5;
      overflow-wrap: anywhere;
    }
    section {
      border-top: 1px solid var(--border, #8885);
      padding-block: 12px;
    }
    h3,
    p {
      margin: 0 0 6px;
    }
    h3 {
      font-size: 1em;
    }
    p {
      font-size: 14px;
      color: var(--muted, inherit);
    }
    label {
      display: block;
      margin-block: 6px;
    }
    input,
    select {
      max-width: 100%;
      box-sizing: border-box;
      font: inherit;
      accent-color: var(--accent);
    }
    input[type="text"],
    select {
      border: 1px solid var(--input, #8885);
      padding: 6px 10px;
      border-radius: 8px;
      background: var(--bg, transparent);
      color: inherit;
    }
    a {
      color: var(--accent, inherit);
    }
    [role="alert"] {
      color: var(--danger, #bf3838);
    }
    [role="status"] {
      font-weight: 600;
    }
  `;
  protected override willUpdate(changes: Map<PropertyKey, unknown>) {
    if (changes.has("report")) {
      this.reviewed = false;
    }
  }

  private async checkRevision(file?: File) {
    const attempt = ++this.attempt;
    this.revision = "";
    if (!file) {
      return;
    }
    if (!/\.pdf$/i.test(file.name) || file.size > 20 * 1024 * 1024) {
      this.revision = "Choose a revision PDF up to 20 MB.";
      return;
    }
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (attempt !== this.attempt) {
        return;
      }
      if (!new TextDecoder().decode(bytes.subarray(0, 5)).startsWith("%PDF-")) {
        this.revision = "Choose a PDF file.";
        return;
      }
      if (file.size === this.manuscript.size) {
        const paper = new Uint8Array(await this.manuscript.arrayBuffer());
        if (attempt !== this.attempt) {
          return;
        }
        if (bytes.every((byte, i) => byte === paper[i])) {
          this.revision = "This is the manuscript. Choose the separate explanation of revisions.";
          return;
        }
      }
      this.revision = "distinct";
    } catch {
      if (attempt === this.attempt) {
        this.revision = "Could not read the file. Choose it again.";
      }
    }
  }
  override render() {
    const format = this.report?.arr;
    const valid = /^~[^\s~/]+\d+$/u.test(this.profile.trim());
    const findings = this.report?.findings ?? [];
    const manual = findings.filter((f) => f.status === "review" && f.author_list_unverified).length;
    const blocked = findings.filter((f) => f.status !== "matched").length - manual;
    const ready =
      valid &&
      this.nominated &&
      this.registered &&
      this.template &&
      (this.kind === "new" || (this.kind === "revision" && this.revision === "distinct")) &&
      format &&
      !format.nonA4.length &&
      format.lineNumbers &&
      !format.revisionHeading &&
      findings.length > 0 &&
      !blocked &&
      (!manual || this.reviewed);
    return html` <section>
        <h3>1. Designated service contributor</h3>
        <p>
          Confirm in OpenReview. A missing nomination or late registration can put the paper in the
          <a
            href="https://aclrollingreview.org/sustainable-reviewing-2026"
            target="_blank"
            rel="noreferrer"
            >review lottery</a
          >.
        </p>
        <input
          type="text"
          aria-label="Contributor OpenReview ID"
          placeholder="~First_Last1"
          .value=${this.profile}
          @input=${(e: Event) => {
            this.profile = (e.target as HTMLInputElement).value;
            this.nominated = false;
            this.registered = false;
          }}
        />
        ${this.profile && !valid
          ? html`<p role="alert">
              Enter the OpenReview profile ID starting with ~ and ending in a number.
            </p>`
          : nothing}
        <label
          ><input
            type="checkbox"
            ?disabled=${!valid}
            .checked=${this.nominated}
            @change=${(e: Event) => {
              this.nominated = (e.target as HTMLInputElement).checked;
              this.registered = false;
            }}
          />
          I nominated this qualified contributor for this paper.</label
        >
        <label
          ><input
            type="checkbox"
            ?disabled=${!this.nominated}
            .checked=${this.registered}
            @change=${(e: Event) => {
              this.registered = (e.target as HTMLInputElement).checked;
            }}
          />
          They confirmed they registered no later than 48 hours after the submission
          deadline.</label
        >
      </section>
      <section>
        <h3>2. ACL format and revisions</h3>
        <select
          aria-label="Submission type"
          .value=${this.kind}
          @change=${(e: Event) => {
            this.kind = (e.target as HTMLSelectElement).value;
            this.attempt++;
            this.revision = "";
          }}
        >
          <option value="">Choose submission type</option>
          <option value="new">New submission</option>
          <option value="revision">Resubmission</option>
        </select>
        ${this.kind === "revision"
          ? html`<label
                >Separate explanation of revisions
                <input
                  type="file"
                  accept=".pdf,application/pdf"
                  @change=${(e: Event) =>
                    void this.checkRevision((e.target as HTMLInputElement).files?.[0])}
              /></label>
              <p>
                Only the PDF header and file difference are checked locally. Upload this file
                separately in OpenReview.
              </p>
              ${this.revision === "distinct"
                ? html`<p>Separate PDF selected.</p>`
                : html`<p role="alert">${this.revision}</p>`}`
          : nothing}
        <label
          ><input
            type="checkbox"
            .checked=${this.template}
            @change=${(e: Event) => {
              this.template = (e.target as HTMLInputElement).checked;
            }}
          />
          I checked the
          <a
            href="https://acl-org.github.io/ACLPUB/formatting.html"
            target="_blank"
            rel="noreferrer"
            >ACL review template</a
          >, anonymity and page limits.</label
        >
        ${format
          ? html`<p>
              ${format.nonA4.length
                ? "Use A4 on pages " + format.nonA4.join(", ") + "."
                : "All pages are A4."}
              ${format.lineNumbers
                ? "Line numbers detected."
                : "Review line numbers not detected. Check review mode."}
              ${format.revisionHeading
                ? "Move the revision explanation to a separate file."
                : "No revision heading detected."}
            </p>`
          : nothing}
      </section>
      <section>
        <h3>3. References and author lists</h3>
        <p>
          ${!this.report
            ? "Run the PDF check to compare cited names with indexed authors."
            : !format || !findings.length
              ? "Incomplete scan. Run the check again."
              : blocked
                ? `${blocked === 1 ? "One reference needs" : blocked + " references need"} attention below. Review the findings and check again.`
                : "Review the results below against the original publications."}
        </p>
        ${manual
          ? html`<label
              ><input
                type="checkbox"
                .checked=${this.reviewed}
                @change=${(e: Event) => {
                  this.reviewed = (e.target as HTMLInputElement).checked;
                }}
              />
              I verified the flagged author lists against the original publications.</label
            >`
          : nothing}
      </section>
      <div role="status">
        ${ready ? "ARR checks complete with your confirmations." : "ARR checks pending"}
      </div>
      <p>This checklist does not submit a paper or verify registration with OpenReview.</p>`;
  }
}
if (!customElements.get("adminbot-arr-preflight")) {
  customElements.define("adminbot-arr-preflight", ArrPreflight);
}
