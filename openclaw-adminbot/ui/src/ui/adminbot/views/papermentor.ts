// The PaperMentor tab: upload an Overleaf source zip, and download it back reviewed -- with every
// reference it cites checked, if the member asks.
//
// The review runs on the AdminBot host (papermentor-pdf) and takes a few minutes; the list below
// the form polls while anything is waiting. The service decides who may upload and whose reviews
// are listed -- this element only draws what it is sent.
//
// The PDF Reference Checker used to be a tab of its own. Its check is now a step of the review,
// and its PDF-only form is a view of this page for a member who has a PDF and no source.
//
// The page shows one job at a time behind the shared tab bar (page-views.ts): start a review,
// check a PDF's references, read past reviews, and -- for admins, when the page slots them in --
// the OpenReview submissions.
import { css, html, LitElement, nothing, type PropertyValues } from "lit";
import { property, state } from "lit/decorators.js";
import { memberAuthHeaders } from "../api/device-clock.ts";
import { onViewSessionReset } from "../view-session-reset.ts";
import { renderPageViews, viewFromHash, writeViewHash, type PageView } from "./page-views.ts";
import {
  referenceFindingStyles,
  renderReferenceFindings,
  type ReferenceCheckerId,
  type ReferenceFindingView,
} from "./reference-checker.ts";

export type PaperMentorReviewFile =
  | "commented_zip"
  | "reviewed_pdf"
  | "report"
  | "edits_diff"
  | "references"
  | "lab_checks";

export type PaperMentorReferenceSummary = {
  status: "checked" | "failed" | "skipped";
  source?: "bib" | "pdf";
  total?: number;
  matched?: number;
  needs_review?: number;
  not_found?: number;
  unavailable?: number;
  skipped_entries?: number;
  message?: string;
};

/** The lab's own rules, checked by AdminBot on the source: counts only, the findings are in the file. */
export type PaperMentorLabCheckSummary = {
  status: "checked" | "no_source";
  fail: number;
  suggestion: number;
  acknowledgments?: boolean;
};

export type PaperMentorReview = {
  id: string;
  label: string;
  venue: string;
  status: "queued" | "running" | "reviewed" | "rejected" | "failed";
  phase?: "review" | "references";
  check_references?: boolean;
  references?: PaperMentorReferenceSummary;
  lab_checks?: PaperMentorLabCheckSummary;
  created_at: string;
  finished_at?: string;
  message?: string;
  comments?: number;
  by_severity?: Record<string, number>;
  pdf?: boolean;
  files: PaperMentorReviewFile[];
  downloads: Array<{ kind: PaperMentorReviewFile; filename: string }>;
};

export type PaperMentorOverview = {
  enabled: boolean;
  model_provider: string | null;
  venues: string[];
  max_zip_bytes: number | null;
  checks_references: boolean;
  reference_checkers: ReferenceCheckerId[];
  reviews: PaperMentorReview[];
};

const DEFAULT_MAX_ZIP_BYTES = 40 * 1024 * 1024;
const POLL_MS = 10_000;
export const PAPERMENTOR_CONSENT = "send-draft-to-model-provider";
export const REFERENCE_CHECK_CONSENT = "query-reference-databases";

const FILE_LABELS: Record<PaperMentorReviewFile, string> = {
  commented_zip: "Download reviewed zip",
  reviewed_pdf: "Annotated PDF",
  report: "Report (review.md)",
  edits_diff: "Suggested edits (.diff)",
  references: "Reference check (.json)",
  lab_checks: "Lab checks",
};

const STATUS_LABELS: Record<PaperMentorReview["status"], string> = {
  queued: "Waiting",
  running: "Reviewing…",
  reviewed: "Done",
  rejected: "Could not review",
  failed: "Failed",
};

type PaperMentorViewId = "review" | "references" | "reviews" | "submissions";

/** The view the member picked, until the session resets; null follows the address. */
let paperMentorView: PaperMentorViewId | null = null;

export function resetPaperMentorSessionState(): void {
  paperMentorView = null;
}
onViewSessionReset(resetPaperMentorSessionState);

export class PaperMentorView extends LitElement {
  @property() baseUrl = "";
  @property() sessionToken = "";
  @state() private overview: PaperMentorOverview | null = null;
  @state() private file: File | null = null;
  @state() private venue = "";
  @state() private consent = false;
  /** On by default: checking the references is part of the review unless the member opts out. */
  @state() private checkReferences = true;
  /** Reference findings by review id, fetched when the member opens them. */
  @state() private findings: Record<string, ReferenceFindingView[] | "loading"> = {};
  @state() private busy = false;
  @state() private error = "";
  @state() private notice = "";
  private generation = 0;
  private timer?: ReturnType<typeof setTimeout>;

  static override styles = [
    referenceFindingStyles,
    css`
      :host {
        display: block;
        max-width: 860px;
      }
      /* One view shows at a time, under the tab bar: no boxes, no dividers (ui/DESIGN.md). */
      section {
        margin-bottom: var(--space-6, 24px);
      }
      h3 {
        margin-top: 0;
      }
      p {
        line-height: 1.5;
      }
      .hint {
        color: var(--muted, #888);
        font-size: 14px;
      }
      label.field {
        display: block;
        margin: var(--space-3, 12px) 0;
      }
      select {
        font: inherit;
        padding: var(--space-2, 8px) var(--space-3, 12px);
        width: 100%;
        box-sizing: border-box;
        color: var(--text, inherit);
        background: var(--bg, transparent);
        border: 1px solid var(--input, #8885);
        border-radius: var(--radius-lg, 8px);
        margin-top: var(--space-2, 8px);
      }
      .drop {
        overflow-wrap: anywhere;
        display: block;
        position: relative;
        padding: var(--space-6, 24px) var(--space-5, 20px);
        border: 2px dashed var(--border, #8885);
        border-radius: var(--radius-lg, 8px);
        text-align: center;
        cursor: pointer;
        margin: var(--space-3, 12px) 0;
      }
      .drop:focus-within {
        outline: 2px solid var(--accent, #5875e8);
      }
      .drop input {
        position: absolute;
        width: 1px;
        height: 1px;
        opacity: 0;
      }
      button {
        padding: var(--space-2, 8px) var(--space-5, 20px);
        border: 0;
        border-radius: var(--radius-lg, 8px);
        cursor: pointer;
        background: var(--accent, #5875e8);
        color: var(--accent-foreground, white);
        font: inherit;
      }
      button.secondary {
        padding: var(--space-1, 4px) var(--space-3, 12px);
        font-size: 13px;
        background: transparent;
        color: inherit;
        border: 1px solid var(--border, #8885);
        margin: var(--space-2, 8px) var(--space-2, 8px) 0 0;
      }
      /* The main download of each review. Every review has one, so it is marked by weight and
         a stronger outline rather than an accent fill: one accent button per section. */
      button.secondary.primary {
        font-weight: 600;
        border-color: var(--border-hover, #888);
      }
      button:disabled {
        opacity: 0.5;
        cursor: default;
      }
      [role="alert"] {
        color: var(--danger, #dc5353);
      }
      .review {
        border-top: 1px solid var(--border, #8885);
        padding: var(--space-4, 16px) 0;
        overflow-wrap: anywhere;
      }
      .review header {
        display: flex;
        justify-content: space-between;
        gap: var(--space-3, 12px);
        flex-wrap: wrap;
      }
      .status {
        font-size: 12px;
        padding: 2px var(--space-2, 8px);
        border-radius: var(--radius-md, 6px);
        border: 1px solid var(--border, #8885);
        white-space: nowrap;
      }
      .status[data-status="reviewed"] {
        color: var(--ok, #29966b);
        border-color: var(--ok, #29966b);
      }
      .status[data-status="failed"],
      .status[data-status="rejected"] {
        color: var(--danger, #dc5353);
        border-color: var(--danger, #dc5353);
      }
      .findings {
        margin-top: var(--space-3, 12px);
      }
      /* The shared tab bar and fold (components.css) do not reach into this shadow root, so the
         few rules they need are repeated here. */
      .page-tabs {
        display: flex;
        flex-wrap: wrap;
        gap: var(--space-1, 4px);
        row-gap: var(--space-1, 4px);
        border-bottom: 1px solid var(--border, #8885);
        margin-bottom: var(--space-4, 16px);
      }
      .page-tabs a {
        display: inline-flex;
        align-items: center;
        gap: var(--space-2, 8px);
        min-height: 44px;
        padding: var(--space-2, 8px) var(--space-3, 12px);
        border-bottom: 2px solid transparent;
        color: var(--muted, #888);
        text-decoration: none;
        white-space: nowrap;
      }
      .page-tabs a[data-active="true"] {
        border-bottom-color: var(--accent, #5875e8);
        color: var(--text, inherit);
        font-weight: 650;
      }
      .page-tabs a:hover {
        color: var(--text, inherit);
      }
      .page-tabs a:focus-visible {
        outline: 2px solid var(--accent, #5875e8);
        outline-offset: 2px;
      }
      .page-views__count {
        min-width: 1.5em;
        padding: 0 0.4em;
        border-radius: 999px;
        background: var(--bg-hover, #8882);
        color: var(--text, inherit);
        font-size: 13px;
        font-weight: 600;
        text-align: center;
      }
      details > summary {
        display: inline-flex;
        align-items: center;
        gap: var(--space-2, 8px);
        min-height: 32px;
        cursor: pointer;
        list-style: none;
        color: var(--muted, #888);
        font-size: 14px;
      }
      details > summary::-webkit-details-marker {
        display: none;
      }
      details > summary::after {
        content: "";
        width: 5px;
        height: 5px;
        border-right: 1.5px solid currentColor;
        border-bottom: 1.5px solid currentColor;
        transform: rotate(45deg) translateY(-2px);
        transition: transform 0.15s ease;
      }
      details[open] > summary::after {
        transform: rotate(225deg);
      }
      details > summary:focus-visible {
        outline: 2px solid var(--accent, #5875e8);
        outline-offset: 2px;
      }
      .fold-body {
        margin: 0 0 var(--space-2, 8px);
      }
      .review p {
        margin: var(--space-1, 4px) 0;
      }
      .review .actions {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--space-2, 8px);
        margin-top: var(--space-2, 8px);
      }
      .review .actions button.secondary {
        margin: 0;
      }
      .review details .actions {
        margin-top: 0;
      }
    `,
  ];

  protected override willUpdate(changed: PropertyValues) {
    if (changed.has("sessionToken") || changed.has("baseUrl")) {
      this.generation++;
      this.overview = null;
      this.findings = {};
      this.error = "";
      this.notice = "";
      void this.load();
    }
  }

  override disconnectedCallback() {
    this.generation++;
    clearTimeout(this.timer);
    super.disconnectedCallback();
  }

  private url(path: string) {
    return `${this.baseUrl.replace(/\/$/u, "")}${path}`;
  }

  private get maxZipBytes() {
    return this.overview?.max_zip_bytes ?? DEFAULT_MAX_ZIP_BYTES;
  }

  private async load() {
    clearTimeout(this.timer);
    if (!this.sessionToken) {
      return;
    }
    const generation = this.generation;
    try {
      const response = await fetch(this.url("/papermentor/reviews"), {
        headers: memberAuthHeaders(this.sessionToken),
      });
      const body = await response.json();
      if (generation !== this.generation) {
        return;
      }
      if (!response.ok) {
        throw new Error(body.error?.message || "PaperMentor reviews could not be loaded.");
      }
      this.overview = body as PaperMentorOverview;
      if (this.overview.reviews.some((r) => r.status === "queued" || r.status === "running")) {
        this.timer = setTimeout(() => void this.load(), POLL_MS);
      }
    } catch (error) {
      if (generation === this.generation) {
        this.error = error instanceof Error ? error.message : "PaperMentor could not be reached.";
      }
    }
  }

  private selectFile(files: FileList | File[]) {
    this.error = "";
    this.file = null;
    const file = files[0];
    const megabytes = Math.floor(this.maxZipBytes / (1024 * 1024));
    if (files.length !== 1 || !file?.name.toLowerCase().endsWith(".zip")) {
      this.error = "Choose one .zip file (Overleaf: Menu → Download → Source).";
    } else if (!file.size || file.size > this.maxZipBytes) {
      this.error = `Choose a non-empty zip of ${megabytes} MB or smaller.`;
    } else {
      this.file = file;
    }
  }

  private ready(): boolean {
    return Boolean(this.file && this.consent && !this.busy && this.overview?.enabled);
  }

  private async submit() {
    if (!this.ready() || !this.file) {
      return;
    }
    const generation = this.generation;
    this.busy = true;
    this.error = "";
    this.notice = "";
    try {
      const params = new URLSearchParams({
        consent: PAPERMENTOR_CONSENT,
        filename: this.file.name.replace(/\.zip$/iu, ""),
        ...(this.venue ? { venue: this.venue } : {}),
        // Ticking the box is the member's agreement to the database lookups.
        ...(this.checkReferences && this.overview?.checks_references
          ? { check_references: "1", references_consent: REFERENCE_CHECK_CONSENT }
          : {}),
      });
      const response = await fetch(this.url(`/papermentor/reviews?${params.toString()}`), {
        method: "POST",
        headers: { ...memberAuthHeaders(this.sessionToken), "Content-Type": "application/zip" },
        body: this.file,
      });
      const answer = await response.json().catch(() => ({}));
      if (generation !== this.generation) {
        return;
      }
      if (!response.ok) {
        throw new Error(answer.error?.message || "The review could not be started.");
      }
      this.notice = "Review started. You get a notification when it is ready.";
      this.file = null;
      await this.load();
      // Show the new review in its list, where it updates by itself while it runs.
      if (generation === this.generation && this.overview?.reviews.length) {
        this.selectView("reviews");
      }
    } catch (error) {
      if (generation === this.generation) {
        this.error = error instanceof Error ? error.message : "The review could not be started.";
      }
    } finally {
      if (generation === this.generation) {
        this.busy = false;
      }
    }
  }

  private async download(review: PaperMentorReview, kind: PaperMentorReviewFile) {
    this.error = "";
    try {
      const response = await fetch(this.url(`/papermentor/reviews/${review.id}/files/${kind}`), {
        headers: memberAuthHeaders(this.sessionToken),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.error?.message || "The file could not be downloaded.");
      }
      const filename =
        review.downloads.find((entry) => entry.kind === kind)?.filename ?? `papermentor-${kind}`;
      const url = URL.createObjectURL(await response.blob());
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filename;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      this.error = error instanceof Error ? error.message : "The file could not be downloaded.";
    }
  }

  private async toggleFindings(review: PaperMentorReview) {
    if (this.findings[review.id]) {
      const { [review.id]: _closed, ...rest } = this.findings;
      this.findings = rest;
      return;
    }
    this.findings = { ...this.findings, [review.id]: "loading" };
    try {
      const response = await fetch(this.url(`/papermentor/reviews/${review.id}/files/references`), {
        headers: memberAuthHeaders(this.sessionToken),
      });
      const body = await response.json();
      if (!response.ok) {
        throw new Error(body.error?.message || "The reference check could not be loaded.");
      }
      this.findings = {
        ...this.findings,
        [review.id]: (body.findings ?? []) as ReferenceFindingView[],
      };
    } catch (error) {
      const { [review.id]: _failed, ...rest } = this.findings;
      this.findings = rest;
      this.error =
        error instanceof Error ? error.message : "The reference check could not be loaded.";
    }
  }

  private renderReferences(review: PaperMentorReview) {
    const references = review.references;
    if (!references) {
      return review.status === "running" && review.check_references
        ? html`<p class="hint">References are checked after the review.</p>`
        : nothing;
    }
    if (references.status !== "checked") {
      return html`<p class="hint">${references.message ?? "The references were not checked."}</p>`;
    }
    const opened = this.findings[review.id];
    // "pdf" only on a review from before the check stopped reading the built PDF.
    const toLook = (references.needs_review ?? 0) + (references.unavailable ?? 0);
    const summary =
      `${references.total ?? 0} references checked` +
      (references.source === "pdf" ? " (from the PDF)" : "") +
      ` · ${references.matched ?? 0} matched · ${references.not_found ?? 0} not found` +
      ` · ${toLook} to look at`;
    return html`<p>${summary}</p>
      ${references.skipped_entries
        ? html`<p class="hint">${references.skipped_entries} cited key(s) not checked.</p>`
        : nothing}
      <button class="secondary" @click=${() => void this.toggleFindings(review)}>
        ${opened ? "Hide reference check" : "Show reference check"}
      </button>
      ${opened === "loading"
        ? html`<p role="status">Loading…</p>`
        : opened
          ? html`<div class="findings">
              ${renderReferenceFindings(opened)}
              <p class="hint">
                Checked by CheckIfExist. A missing match is not proof of fabrication.
              </p>
            </div>`
          : nothing}`;
  }

  private selectView(view: PaperMentorViewId) {
    paperMentorView = view;
    writeViewHash(view);
    this.requestUpdate();
  }

  /** True once the page has slotted the admins' OpenReview checks into this element. */
  private get hasSubmissions() {
    return [...this.children].some((child) => child.getAttribute("slot") === "submissions");
  }

  private views(overview: PaperMentorOverview): PageView<PaperMentorViewId>[] {
    return [
      ...(overview.enabled ? [{ id: "review" as const, label: "Review a paper" }] : []),
      { id: "references" as const, label: "Check references" },
      // Rule 10: no tab for an empty list.
      ...(overview.reviews.length
        ? [{ id: "reviews" as const, label: "My reviews", count: overview.reviews.length }]
        : []),
      ...(this.hasSubmissions ? [{ id: "submissions" as const, label: "Submissions" }] : []),
    ];
  }

  private renderForm(overview: PaperMentorOverview) {
    const megabytes = Math.floor(this.maxZipBytes / (1024 * 1024));
    return html`<section
      role="tabpanel"
      aria-label="Review a paper"
      data-testid="papermentor-review"
    >
      <label
        class="drop"
        @dragover=${(event: DragEvent) => event.preventDefault()}
        @drop=${(event: DragEvent) => {
          event.preventDefault();
          if (event.dataTransfer && !this.busy) {
            this.selectFile(event.dataTransfer.files);
          }
        }}
      >
        ${this.file ? this.file.name : "Drop the Overleaf source zip here, or choose a file"}
        <input
          type="file"
          accept=".zip,application/zip"
          aria-label="Choose zip"
          ?disabled=${this.busy}
          @change=${(event: Event) => {
            const input = event.target as HTMLInputElement;
            if (input.files) {
              this.selectFile(input.files);
            }
            input.value = "";
          }}
        />
      </label>
      <p class="hint">Overleaf: Menu → Download → Source. Up to ${megabytes} MB.</p>
      <label class="field"
        >Venue
        <select
          .value=${this.venue}
          ?disabled=${this.busy}
          @change=${(event: Event) => {
            this.venue = (event.target as HTMLSelectElement).value;
          }}
        >
          <option value="">arXiv (general)</option>
          ${overview.venues
            .filter((venue) => venue !== "arxiv")
            .map(
              (venue) =>
                html`<option value=${venue}>${venue.replaceAll("_", " ").toUpperCase()}</option>`,
            )}
        </select></label
      >
      <label class="field"
        ><input
          type="checkbox"
          .checked=${this.consent}
          ?disabled=${this.busy}
          @change=${(event: Event) => {
            this.consent = (event.target as HTMLInputElement).checked;
          }}
        />
        Send the draft's text to ${overview.model_provider ?? "the model provider"}</label
      >
      ${overview.checks_references
        ? html`<label class="field"
              ><input
                type="checkbox"
                name="check-references"
                .checked=${this.checkReferences}
                ?disabled=${this.busy}
                @change=${(event: Event) => {
                  this.checkReferences = (event.target as HTMLInputElement).checked;
                }}
              />
              Check the references too</label
            >
            <details class="adminbot-fold" data-testid="papermentor-references-why">
              <summary>What is sent?</summary>
              <p class="hint fold-body">
                Only the references, from the zip's .bib files (or \\bibitem list), to Crossref,
                Semantic Scholar, OpenAlex, DBLP and arXiv.
              </p>
            </details>`
        : nothing}
      <button ?disabled=${!this.ready()} @click=${() => void this.submit()}>
        ${this.busy ? "Uploading…" : "Start review"}
      </button>
    </section>`;
  }

  private renderReview(review: PaperMentorReview) {
    const severity = review.by_severity ?? {};
    const counts =
      review.status === "reviewed"
        ? `${review.comments ?? 0} comments` +
          (severity.critical ? ` · ${severity.critical} critical` : "") +
          (severity.warning ? ` · ${severity.warning} warnings` : "") +
          (severity.suggestion ? ` · ${severity.suggestion} suggestions` : "")
        : "";
    // The reference check is read in place; its JSON is not something to download.
    const downloads = review.downloads.filter(({ kind }) => kind !== "references");
    const main = downloads.find(({ kind }) => kind === "commented_zip");
    // The lab checks stand beside the main download: they are kept when the model review fails.
    const lab = downloads.find(({ kind }) => kind === "lab_checks");
    const others = downloads.filter(
      ({ kind }) => kind !== "commented_zip" && kind !== "lab_checks",
    );
    const fileButton = (kind: PaperMentorReviewFile) =>
      html`<button
        class="secondary ${kind === "commented_zip" ? "primary" : ""}"
        @click=${() => void this.download(review, kind)}
      >
        ${FILE_LABELS[kind]}
      </button>`;
    return html`<div class="review">
      <header>
        <strong>${review.label}</strong>
        <span class="status" data-status=${review.status}
          >${review.status === "running" && review.phase === "references"
            ? "Checking references…"
            : STATUS_LABELS[review.status]}</span
        >
      </header>
      <p class="hint">
        ${review.venue} ·
        ${new Date(review.created_at).toLocaleString()}${counts
          ? html` · <span class="counts">${counts}</span>`
          : nothing}
      </p>
      ${review.status === "reviewed" && !review.pdf
        ? html`<p class="hint">No PDF: the comments are in the zip and the report.</p>`
        : nothing}
      ${review.message ? html`<p>${review.message}</p>` : nothing} ${this.renderLabChecks(review)}
      ${this.renderReferences(review)}
      ${downloads.length
        ? html`<div class="actions">
            ${main ? fileButton(main.kind) : nothing} ${lab ? fileButton(lab.kind) : nothing}
            ${others.length
              ? html`<details class="adminbot-fold" data-testid="papermentor-more-files">
                  <summary>More files</summary>
                  <div class="actions">${others.map(({ kind }) => fileButton(kind))}</div>
                </details>`
              : nothing}
          </div>`
        : nothing}
    </div>`;
  }

  /** One line: what the lab checks found. The findings and the text to paste are in the file. */
  private renderLabChecks(review: PaperMentorReview) {
    const lab = review.lab_checks;
    if (lab?.status !== "checked") {
      return nothing;
    }
    const parts = [
      lab.fail ? `${lab.fail} to fix` : "all pass",
      ...(lab.suggestion ? [`${lab.suggestion} suggested`] : []),
      ...(lab.acknowledgments ? ["acknowledgments text ready"] : []),
    ];
    return html`<p class="hint" data-testid="papermentor-lab-checks">
      Lab checks: <span class="counts">${parts.join(" · ")}</span>
    </p>`;
  }

  override render() {
    const overview = this.overview;
    if (!overview) {
      return this.error
        ? html`<p role="alert">${this.error}</p>`
        : html`<p role="status">Loading…</p>`;
    }
    const views = this.views(overview);
    const fallback = views[0].id;
    const chosen = paperMentorView ?? viewFromHash(views, fallback);
    const active = views.some((view) => view.id === chosen) ? chosen : fallback;
    return html`${renderPageViews({
        label: "PaperMentor",
        views,
        active,
        onSelect: (view) => this.selectView(view),
        testId: "papermentor-views",
      })}
      ${this.error ? html`<p role="alert">${this.error}</p>` : nothing}
      ${this.notice ? html`<p role="status">${this.notice}</p>` : nothing}
      ${active === "review" ? this.renderForm(overview) : nothing}
      <!-- Kept mounted while hidden, so a checked PDF's results survive a switch of view. -->
      <section
        role="tabpanel"
        aria-label="Check references"
        data-testid="papermentor-references"
        ?hidden=${active !== "references"}
      >
        <adminbot-reference-checker
          .baseUrl=${this.baseUrl}
          .sessionToken=${this.sessionToken}
          .checkers=${overview.reference_checkers}
        ></adminbot-reference-checker>
      </section>
      ${active === "reviews"
        ? html`<section
            role="tabpanel"
            aria-label="My reviews"
            aria-live="polite"
            data-testid="papermentor-reviews"
          >
            ${overview.reviews.map((review) => this.renderReview(review))}
            <p class="hint">Only you see your reviews. They are deleted after two weeks.</p>
          </section>`
        : nothing}
      <section
        role="tabpanel"
        aria-label="Submissions"
        data-testid="papermentor-submissions"
        ?hidden=${active !== "submissions"}
      >
        <slot name="submissions" @slotchange=${() => this.requestUpdate()}></slot>
      </section>`;
  }
}

if (!customElements.get("adminbot-papermentor")) {
  customElements.define("adminbot-papermentor", PaperMentorView);
}
