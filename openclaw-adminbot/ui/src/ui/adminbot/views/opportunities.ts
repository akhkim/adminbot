import { html, nothing, LitElement } from "lit";
import { live } from "lit/directives/live.js";
import {
  deleteOpportunity,
  decideOpportunity,
  decideOpportunityDeadline,
  fetchOpportunities,
  submitOpportunity,
  updateOpportunity,
} from "../api/deadlines.ts";
import { loadStoredMemberSession, resolveAdminBotBaseUrl } from "../auth/session.ts";
import {
  OPPORTUNITIES,
  OPPORTUNITY_CATEGORIES,
  OPPORTUNITY_CATEGORY_LABELS,
  isContributedOpportunity,
  type AdminBotOpportunityDraft,
  type AdminBotOpportunityView,
  type Opportunity,
  type OpportunityCategory,
} from "../data/opportunities-data.ts";
// Control UI view renders the AdminBot Opportunities board: PhD programs, internships, grants and
// awards, and Rising Stars workshops, split across sub-tabs.
//
// Two sources, merged at read time. The bundled OPPORTUNITIES snapshot is lab-vetted and ships with
// the build. Member-contributed entries come from the service, which decides what this caller may
// see: approved entries for everybody including a signed-out visitor, plus the caller's own
// submissions whatever state they are in. The board is a public tab, so the add/edit/delete
// controls only render for a member with a session -- and the service re-checks every one of them,
// because the hidden control is visibility, not security.
//
// Undated entries are first-class here rather than filtered out: an annual program whose next
// cycle has not been announced is still the thing a member wants to know exists. They render as
// "Deadline TBA" and sort last, never as an expired or invented date.
import { renderDateControl } from "../date-control.ts";
import { renderPageViews, viewFromHash } from "./page-views.ts";

const MS_DAY = 86_400_000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

type Filter = OpportunityCategory | "all";

const VIEW_IDS: readonly Filter[] = ["all", ...OPPORTUNITY_CATEGORIES];

function viewLabel(id: Filter): string {
  return id === "all" ? "All" : OPPORTUNITY_CATEGORY_LABELS[id];
}

/** Rows drawn at first, and added by each "Show more". Keeps the first paint short and fast. */
export const OPPORTUNITY_PAGE_SIZE = 20;

// AoE (UTC-12): a wall-clock deadline maps to its UTC instant + 12h. Same convention as the
// deadlines board, so a date means the same thing on both tabs.
function aoeInstantMs(aoe: string): number {
  const m = /(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/u.exec(aoe);
  if (!m) {
    return Number.NaN;
  }
  const [, y, mo, d, h, mi, s] = m.map(Number);
  return Date.UTC(y, mo - 1, d, h, mi, s) + 12 * 3600 * 1000;
}

function aoeDateLabel(aoe: string): string {
  const m = /(\d{4})-(\d{2})-(\d{2})/u.exec(aoe);
  return m ? `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}, ${m[1]}` : "";
}

// "in 12 days" / "in 1 day" / "today". Deliberately coarser than the deadlines board's live
// countdown: this is a browsing surface, not a submission-day clock.
function relativeLabel(instant: number, now: number): string {
  const days = Math.floor((instant - now) / MS_DAY);
  if (days < 0) {
    return "closed";
  }
  if (days === 0) {
    return "today";
  }
  return days === 1 ? "in 1 day" : `in ${days} days`;
}

function urgencyColor(instant: number, now: number): string {
  if (!Number.isFinite(instant)) {
    return "#66799a";
  }
  const days = Math.floor((instant - now) / MS_DAY);
  if (days < 0) {
    return "#66799a";
  }
  if (days <= 7) {
    return "#f2606a";
  }
  if (days <= 30) {
    return "#eab54a";
  }
  return "#34d3a6";
}

type Row = { item: Opportunity | AdminBotOpportunityView; instant: number };

// Dated entries ascending, then undated. NaN never participates in the numeric compare, so the
// ordering stays total regardless of how many entries are undated. Undated entries go by host
// first: most PhD programs share a name ("PhD in Computer Science"), so ordering by name alone
// scatters universities, while ordering by host reads like a list of schools.
function sortRows(rows: Row[]): Row[] {
  return [...rows].sort((a, b) => {
    const aDated = Number.isFinite(a.instant);
    const bDated = Number.isFinite(b.instant);
    if (aDated && bDated) {
      return a.instant - b.instant;
    }
    if (aDated !== bDated) {
      return aDated ? -1 : 1;
    }
    return (
      (a.item.org ?? a.item.name).localeCompare(b.item.org ?? b.item.name) ||
      a.item.name.localeCompare(b.item.name)
    );
  });
}

export type BoardEntry = Opportunity | AdminBotOpportunityView;

export function opportunityRows(filter: Filter, items: BoardEntry[] = OPPORTUNITIES): Row[] {
  const scoped = filter === "all" ? items : items.filter((item) => item.category === filter);
  return sortRows(scoped.map((item) => ({ item, instant: aoeInstantMs(item.deadline_aoe) })));
}

export function categoryCount(category: Filter, items: BoardEntry[] = OPPORTUNITIES): number {
  return category === "all"
    ? items.length
    : items.filter((item) => item.category === category).length;
}

/** Rows whose name or host contains the query, ignoring case. A blank query keeps every row. */
export function searchRows(rows: Row[], query: string): Row[] {
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return rows;
  }
  return rows.filter(({ item }) => `${item.name} ${item.org ?? ""}`.toLowerCase().includes(needle));
}

const EMPTY_FORM: () => AdminBotOpportunityDraft = () => ({
  name: "",
  category: "rising_stars",
  org: "",
  deadline_aoe: "",
  link: "",
  eligibility: "",
  note: "",
  application_window: "",
});

// Custom element so the sub-tab selection lives with the view rather than in app state -- nothing
// outside this tab needs to know which category is showing. The filter is a plain field driven by
// an explicit requestUpdate(), not a Lit reactive property: a declared property plus a class field
// would shadow the generated accessor and silently break reactivity.
class AdminbotOpportunitiesView extends LitElement {
  /** Read from the address on connect, so a link or a reload keeps the chosen type. */
  private filter: Filter = "all";
  private query = "";
  private shown = OPPORTUNITY_PAGE_SIZE;
  private formOpen = false;
  private form = EMPTY_FORM();
  private deadlineTba = false;
  private pendingDeleteId: string | null = null;
  private editingId: string | null = null;
  /**
   * Whether this viewer may contribute at all.
   *
   * Read once from the stored session rather than passed in, because this element is rendered from
   * two places -- the signed-in app and the visitor shell -- and only one of them has props to
   * give it. A stale `true` here buys nothing: every write is re-checked by the service against the
   * session token, so the worst case is a control that renders and then reports a 401.
   */
  private signedIn = Boolean(loadStoredMemberSession());
  private contributed: AdminBotOpportunityView[] = [];
  private notice: { kind: "error" | "success"; text: string } | null = null;
  private busy = false;
  private requestLetter: ((entry: BoardEntry) => void) | undefined;

  /**
   * Opens the Rec Letter Request form with this entry's school filled in.
   *
   * Only the signed-in app passes it. The visitor shell renders this element too and has no letters
   * tab to send anyone to, so without the callback the button simply does not render.
   */
  set onRequestLetter(value: ((entry: BoardEntry) => void) | undefined) {
    this.requestLetter = value;
    this.requestUpdate();
  }

  get onRequestLetter(): ((entry: BoardEntry) => void) | undefined {
    return this.requestLetter;
  }

  protected override createRenderRoot(): HTMLElement {
    return this;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.filter = viewFromHash(
      VIEW_IDS.map((id) => ({ id })),
      "all",
    );
    void this.load();
  }

  private async load(): Promise<void> {
    const stored = loadStoredMemberSession();
    this.signedIn = Boolean(stored);
    const result = await fetchOpportunities(resolveAdminBotBaseUrl(), stored?.sessionToken ?? null);
    // A board that cannot reach the service still has the bundled half to show, which is the whole
    // tab for a visitor anyway. Failing to a blank page would be worse than failing to the snapshot.
    this.contributed = result.ok ? result.value : [];
    this.requestUpdate();
  }

  /** The bundled snapshot plus whatever the service decided this caller may see. */
  private entries(): BoardEntry[] {
    return [...OPPORTUNITIES, ...this.contributed];
  }

  private select(next: Filter): void {
    this.filter = next;
    this.shown = OPPORTUNITY_PAGE_SIZE;
    this.requestUpdate();
  }

  private search(query: string): void {
    this.query = query;
    this.shown = OPPORTUNITY_PAGE_SIZE;
    this.requestUpdate();
  }

  /** Draws the next page and moves focus to its first row, so a keyboard user carries on there. */
  private showMore(): void {
    const first = this.shown;
    this.shown += OPPORTUNITY_PAGE_SIZE;
    this.requestUpdate();
    void this.updateComplete.then(() => {
      this.querySelectorAll<HTMLElement>(".opp-row")[first]?.focus();
    });
  }

  private openForm(): void {
    this.form = EMPTY_FORM();
    this.deadlineTba = false;
    this.formOpen = true;
    this.requestUpdate();
  }

  private closeForm(): void {
    this.formOpen = false;
    this.editingId = null;
    this.requestUpdate();
  }

  private updateField<K extends keyof AdminBotOpportunityDraft>(
    key: K,
    value: AdminBotOpportunityDraft[K],
  ): void {
    (this.form as Record<string, unknown>)[key] = value;
    this.requestUpdate();
  }

  private toggleDeadlineTba(): void {
    this.deadlineTba = !this.deadlineTba;
    if (this.deadlineTba) {
      this.form.deadline_aoe = "";
    }
    this.requestUpdate();
  }

  private async submitForm(): Promise<void> {
    const stored = loadStoredMemberSession();
    if (!stored || this.busy) {
      return;
    }
    const draft: AdminBotOpportunityDraft = {
      ...this.form,
      name: this.form.name.trim(),
      org: this.form.org?.trim() || undefined,
      deadline_aoe: this.form.deadline_aoe?.trim() || "",
      link: this.form.link?.trim() || undefined,
      eligibility: this.form.eligibility?.trim() || undefined,
      note: this.form.note?.trim() || undefined,
      application_window: this.form.application_window?.trim() || undefined,
    };
    if (!draft.name) {
      return;
    }
    this.busy = true;
    this.notice = null;
    this.requestUpdate();
    try {
      const baseUrl = resolveAdminBotBaseUrl();
      const result = this.editingId
        ? await updateOpportunity(this.editingId, draft, stored.sessionToken, baseUrl)
        : await submitOpportunity(draft, stored.sessionToken, baseUrl);
      if (!result.ok) {
        this.notice = { kind: "error", text: result.message ?? "That could not be saved." };
        return;
      }
      this.notice = {
        kind: "success",
        // Worth saying out loud: a member who adds an entry and cannot find it on the board should
        // learn here that it is waiting on review, not conclude the save failed.
        text: this.editingId
          ? "Saved."
          : "Submitted. An admin reviews it before it appears for the rest of the lab.",
      };
      this.formOpen = false;
      this.editingId = null;
      await this.load();
    } finally {
      this.busy = false;
      this.requestUpdate();
    }
  }

  private deleteOpp(id: string): void {
    this.pendingDeleteId = id;
    this.requestUpdate();
  }

  private async confirmDelete(): Promise<void> {
    const stored = loadStoredMemberSession();
    const id = this.pendingDeleteId;
    if (!stored || !id || this.busy) {
      this.pendingDeleteId = null;
      this.requestUpdate();
      return;
    }
    this.busy = true;
    this.requestUpdate();
    try {
      const result = await deleteOpportunity(id, stored.sessionToken, resolveAdminBotBaseUrl());
      this.notice = result.ok
        ? { kind: "success", text: "Removed." }
        : { kind: "error", text: result.message ?? "That could not be removed." };
      this.pendingDeleteId = null;
      await this.load();
    } finally {
      this.busy = false;
      this.requestUpdate();
    }
  }

  private cancelDelete(): void {
    this.pendingDeleteId = null;
    this.requestUpdate();
  }

  /**
   * Approve or reject, for an admin.
   *
   * Rendered off the entry's own `status` rather than off a privilege flag this element does not
   * have: a pending row is only ever visible to its submitter or an admin, and the submitter's
   * attempt is refused by the service with a 403 that lands in `notice`.
   */
  /**
   * Accept or dismiss a date the refresh sweep read off this entry's own page.
   *
   * The sweep may only propose. This is where a swept date becomes a published one, and it is a
   * person doing it -- the board is planned against, and a page carrying last year's date is
   * indistinguishable from one carrying next year's until somebody reads it.
   */
  private async decideDeadline(id: string, accept: boolean): Promise<void> {
    const stored = loadStoredMemberSession();
    if (!stored || this.busy) {
      return;
    }
    this.busy = true;
    this.requestUpdate();
    try {
      const result = await decideOpportunityDeadline(
        id,
        accept,
        stored.sessionToken,
        resolveAdminBotBaseUrl(),
      );
      this.notice = result.ok
        ? { kind: "success", text: accept ? "Deadline updated." : "Proposal dismissed." }
        : { kind: "error", text: result.message ?? "That decision could not be recorded." };
      await this.load();
    } finally {
      this.busy = false;
      this.requestUpdate();
    }
  }

  private async decide(id: string, decision: "approve" | "reject"): Promise<void> {
    const stored = loadStoredMemberSession();
    if (!stored || this.busy) {
      return;
    }
    this.busy = true;
    this.requestUpdate();
    try {
      const result = await decideOpportunity(
        id,
        decision,
        stored.sessionToken,
        resolveAdminBotBaseUrl(),
      );
      this.notice = result.ok
        ? { kind: "success", text: decision === "approve" ? "Approved." : "Rejected." }
        : { kind: "error", text: result.message ?? "That decision could not be recorded." };
      await this.load();
    } finally {
      this.busy = false;
      this.requestUpdate();
    }
  }

  private editOpp(id: string): void {
    const opp = this.contributed.find((entry) => entry.id === id);
    if (!opp) {
      return;
    }
    this.editingId = id;
    this.form = {
      name: opp.name,
      category: opp.category,
      org: opp.org ?? "",
      deadline_aoe: opp.deadline_aoe,
      link: opp.link ?? "",
      eligibility: opp.eligibility ?? "",
      note: opp.note ?? "",
      application_window: opp.application_window ?? "",
    };
    this.deadlineTba = !opp.deadline_aoe;
    this.formOpen = true;
    this.requestUpdate();
  }

  private renderForm() {
    if (!this.formOpen) {
      return nothing;
    }
    return html`
      <div class="opp-form-backdrop" @click=${() => this.closeForm()}>
        <form
          class="opp-form"
          @click=${(e: Event) => e.stopPropagation()}
          @submit=${(e: SubmitEvent) => {
            e.preventDefault();
            void this.submitForm();
          }}
        >
          <h3 class="opp-form-title">${this.editingId ? "Edit" : "Add"} Opportunity</h3>

          <label class="opp-form-field">
            <span class="opp-form-label">Name *</span>
            <input
              class="opp-form-input"
              type="text"
              required
              placeholder="Research Internship"
              .value=${this.form.name}
              @input=${(e: Event) => this.updateField("name", (e.target as HTMLInputElement).value)}
            />
          </label>

          <label class="opp-form-field">
            <span class="opp-form-label">Category</span>
            <select
              class="opp-form-input"
              .value=${this.form.category}
              @change=${(e: Event) =>
                this.updateField(
                  "category",
                  (e.target as HTMLSelectElement).value as OpportunityCategory,
                )}
            >
              ${OPPORTUNITY_CATEGORIES.map(
                (cat) => html`<option value=${cat} ?selected=${cat === this.form.category}>
                  ${OPPORTUNITY_CATEGORY_LABELS[cat]}
                </option>`,
              )}
            </select>
          </label>

          <label class="opp-form-field">
            <span class="opp-form-label">Host / Organiser</span>
            <input
              class="opp-form-input"
              type="text"
              placeholder="e.g. MIT, Google"
              .value=${this.form.org ?? ""}
              @input=${(e: Event) => this.updateField("org", (e.target as HTMLInputElement).value)}
            />
          </label>

          <label class="opp-form-field">
            <span class="opp-form-label">Description</span>
            <textarea
              class="opp-form-input opp-form-textarea"
              rows="2"
              placeholder="Who is this for, what does it offer?"
              .value=${this.form.eligibility ?? ""}
              @input=${(e: Event) =>
                this.updateField("eligibility", (e.target as HTMLTextAreaElement).value)}
            ></textarea>
          </label>

          <label class="opp-form-field">
            <span class="opp-form-label">Application window</span>
            <input
              class="opp-form-input"
              type="text"
              placeholder="e.g. Sep 1 – Oct 15, 2026"
              .value=${this.form.application_window ?? ""}
              @input=${(e: Event) =>
                this.updateField("application_window", (e.target as HTMLInputElement).value)}
            />
          </label>

          <div class="opp-form-field">
            <span class="opp-form-label">Deadline (AoE)</span>
            <div class="opp-deadline-row">
              ${this.deadlineTba
                ? html`<span class="opp-tba-badge">TBA</span>`
                : html`
                    ${renderDateControl(
                      html`<input
                        class="opp-form-input opp-form-input--grow"
                        type="datetime-local"
                        .value=${live(this.form.deadline_aoe?.slice(0, 16) ?? "")}
                        @input=${(e: Event) => {
                          const v = (e.target as HTMLInputElement).value;
                          this.updateField("deadline_aoe", v ? `${v.replace("T", " ")}:00` : "");
                        }}
                      />`,
                      this.form.deadline_aoe?.slice(0, 16) ?? "",
                    )}
                  `}
              <button
                type="button"
                class=${`opp-tba-toggle ${this.deadlineTba ? "opp-tba-toggle--active" : ""}`}
                @click=${() => this.toggleDeadlineTba()}
                title=${this.deadlineTba ? "Set a date" : "Mark as TBA"}
              >
                TBA
              </button>
            </div>
          </div>

          <label class="opp-form-field">
            <span class="opp-form-label">Link</span>
            <input
              class="opp-form-input"
              type="url"
              placeholder="https://..."
              .value=${this.form.link ?? ""}
              @input=${(e: Event) => this.updateField("link", (e.target as HTMLInputElement).value)}
            />
          </label>

          <div class="opp-form-actions">
            <button type="button" class="opp-form-btn" @click=${() => this.closeForm()}>
              Cancel
            </button>
            <button type="submit" class="opp-form-btn opp-form-btn--primary">
              ${this.editingId ? "Confirm" : "Add"}
            </button>
          </div>
        </form>
      </div>
    `;
  }

  private renderDeleteConfirm() {
    if (!this.pendingDeleteId) {
      return nothing;
    }
    return html`
      <div class="opp-confirm-backdrop" @click=${() => this.cancelDelete()}>
        <div class="opp-confirm" @click=${(e: Event) => e.stopPropagation()}>
          <p class="opp-confirm-text">Remove this opportunity?</p>
          <div class="opp-confirm-actions">
            <button class="opp-form-btn" @click=${() => this.cancelDelete()}>Cancel</button>
            <button
              class="opp-form-btn opp-form-btn--danger"
              @click=${() => void this.confirmDelete()}
            >
              Delete
            </button>
          </div>
        </div>
      </div>
    `;
  }

  private renderViews(entries: BoardEntry[]) {
    // An empty category is not a place to go: no "0" tab (ui/DESIGN.md rule 10).
    const views = VIEW_IDS.filter(
      (id) => id === "all" || id === this.filter || categoryCount(id, entries) > 0,
    ).map((id) => ({ id, label: viewLabel(id) }));
    return renderPageViews({
      label: "Opportunity type",
      views,
      active: this.filter,
      onSelect: (id) => this.select(id),
      testId: "opp-views",
    });
  }

  /**
   * Who it is for, notes and the application window: kept, but behind one "More" per row so the
   * list reads as a list of names and dates (ui/DESIGN.md rule 15).
   */
  private renderMore(item: BoardEntry) {
    if (!item.eligibility && !item.note && !item.application_window) {
      return nothing;
    }
    return html`<details class="adminbot-fold opp-more" data-testid="opp-more">
      <summary>More</summary>
      <div class="opp-more__body">
        ${item.application_window
          ? html`<div class="opp-window">Applications: ${item.application_window}</div>`
          : nothing}
        ${item.eligibility ? html`<div class="opp-elig">${item.eligibility}</div>` : nothing}
        ${item.note ? html`<div class="opp-note">${item.note}</div>` : nothing}
      </div>
    </details>`;
  }

  private renderRow({ item, instant }: Row, now: number) {
    const dated = Number.isFinite(instant);
    const contributed = isContributedOpportunity(item);
    const pending = contributed && item.status === "pending";
    // Only a member with a session gets controls at all, and only over the contributed half: a
    // bundled row has no server-side identity to edit. The service re-checks both.
    const mine = contributed && this.signedIn;
    return html`
      <div class="opp-row" tabindex="-1" style=${`--u:${urgencyColor(instant, now)}`}>
        <div class="opp-body">
          <div class="opp-name">
            ${item.link
              ? html`<a class="opp-title" href=${item.link} target="_blank" rel="noopener"
                  >${item.name}<span class="opp-title__out" aria-hidden="true">↗</span></a
                >`
              : html`<span class="opp-title">${item.name}</span>`}
            ${contributed
              ? html`<span class="opp-member-tag" title=${item.submitted_by_name ?? ""}
                  >${item.submitted_by_name
                    ? `suggested by ${item.submitted_by_name}`
                    : "member-contributed"}</span
                >`
              : nothing}
            ${pending
              ? html`<span class="opp-pending-tag" title="Waiting on an admin review"
                  >awaiting review</span
                >`
              : nothing}
          </div>
          <div class="opp-sub">
            ${item.org ? html`<span class="opp-org">${item.org}</span>` : nothing}
            ${this.renderMore(item)}
          </div>
        </div>
        <div class="opp-when">
          <span class="opp-date" title=${dated ? "Anywhere on Earth" : nothing}>
            ${dated ? aoeDateLabel(item.deadline_aoe) : "Deadline TBA"}
          </span>
          ${dated ? html`<span class="opp-rel">${relativeLabel(instant, now)}</span>` : nothing}
        </div>
        <!-- Not offered on an entry still awaiting review: a letter is a real ask of a
             professor, and it should rest on a program the lab has vetted. Shown on hover or
             focus, not as a button repeated down the list (ui/DESIGN.md rule 14). -->
        ${this.signedIn && this.requestLetter && !pending
          ? html`<button
              class="opp-letter"
              type="button"
              data-testid="opp-request-letter"
              @click=${() => this.requestLetter?.(item)}
            >
              Request a letter
            </button>`
          : nothing}
        ${mine
          ? html`<div class="opp-actions">
              ${pending
                ? html`
                    <button
                      class="opp-form-btn opp-form-btn--primary opp-decide"
                      ?disabled=${this.busy}
                      @click=${() => void this.decide(item.id, "approve")}
                    >
                      Approve
                    </button>
                    <button
                      class="opp-form-btn opp-decide"
                      ?disabled=${this.busy}
                      @click=${() => void this.decide(item.id, "reject")}
                    >
                      Reject
                    </button>
                  `
                : nothing}
              <button
                class="opp-edit"
                title="Edit"
                aria-label="Edit"
                ?disabled=${this.busy}
                @click=${() => this.editOpp(item.id)}
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <path d="M17 3a2.83 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
                </svg>
              </button>
              <button
                class="opp-delete"
                title="Remove"
                aria-label="Remove"
                ?disabled=${this.busy}
                @click=${() => this.deleteOpp(item.id)}
              >
                &times;
              </button>
            </div>`
          : nothing}
        <!-- Where it came from, when nobody submitted it. A candidate a sweep filed is a claim
             about somebody else's page, so the reviewer gets the line it was read out of and a
             link to check it -- the same bargain the deadline proposal below makes. -->
        ${mine && item.discovered
          ? html`<div class="opp-proposal" data-testid="opp-discovered">
              <div class="opp-proposal__head">
                <strong>Found by the weekly sweep — not submitted by a member</strong>
                <a href=${item.discovered.source_url} target="_blank" rel="noreferrer noopener"
                  >the page it came from</a
                >
              </div>
              <blockquote class="opp-proposal__evidence">${item.discovered.evidence}</blockquote>
            </div>`
          : nothing}
        ${mine && item.proposed_deadline
          ? html`<div class="opp-proposal" data-testid="opp-proposal">
              <div class="opp-proposal__head">
                <strong>${item.proposed_deadline.deadline_aoe.slice(0, 10)}</strong>
                <span
                  >read off
                  <a
                    href=${item.proposed_deadline.source_url}
                    target="_blank"
                    rel="noreferrer noopener"
                    >the programme page</a
                  ></span
                >
              </div>
              <!-- The line the date was read out of. Without it this is a bare assertion and the
                   reviewer has to open the page anyway, which is the work the sweep removes. -->
              <blockquote class="opp-proposal__evidence">
                ${item.proposed_deadline.evidence}
              </blockquote>
              <div class="opp-proposal__actions">
                <button
                  class="opp-form-btn opp-form-btn--primary"
                  ?disabled=${this.busy}
                  data-testid="opp-proposal-accept"
                  @click=${() => void this.decideDeadline(item.id, true)}
                >
                  Use this date
                </button>
                <button
                  class="opp-form-btn"
                  ?disabled=${this.busy}
                  data-testid="opp-proposal-dismiss"
                  @click=${() => void this.decideDeadline(item.id, false)}
                >
                  Dismiss
                </button>
              </div>
            </div>`
          : nothing}
      </div>
    `;
  }

  override render() {
    const now = Date.now();
    const entries = this.entries();
    const matched = searchRows(opportunityRows(this.filter, entries), this.query);
    const visible = matched.slice(0, this.shown);
    const rest = matched.length - visible.length;
    return html`
      <section class="opportunities-view">
        ${this.notice
          ? html`<p class=${`opp-notice opp-notice--${this.notice.kind}`}>${this.notice.text}</p>`
          : nothing}
        ${this.renderViews(entries)}
        <input
          class="adminbot-filter-bar__search opp-search"
          type="search"
          aria-label="Search opportunities"
          placeholder="Search"
          autocomplete="off"
          data-testid="opp-search"
          .value=${live(this.query)}
          @input=${(e: Event) => this.search((e.target as HTMLInputElement).value)}
        />
        <div class="opp-list">
          ${matched.length === 0
            ? html`<p class="intro">${this.query.trim() ? "No match." : "Nothing listed yet."}</p>`
            : visible.map((row) => this.renderRow(row, now))}
        </div>
        ${rest > 0
          ? html`<button
              class="btn btn--sm opp-show-more"
              type="button"
              data-testid="opp-show-more"
              @click=${() => this.showMore()}
            >
              Show more (${rest})
            </button>`
          : nothing}
        ${this.signedIn
          ? html`<button
              class="opp-fab"
              type="button"
              title="Add opportunity"
              aria-label="Add opportunity"
              @click=${() => this.openForm()}
            >
              <svg viewBox="0 0 24 24">
                <line x1="12" y1="5" x2="12" y2="19" />
                <line x1="5" y1="12" x2="19" y2="12" />
              </svg>
            </button>`
          : nothing}
        ${this.renderForm()} ${this.renderDeleteConfirm()}
      </section>
    `;
  }
}

if (!customElements.get("adminbot-opportunities-view")) {
  customElements.define("adminbot-opportunities-view", AdminbotOpportunitiesView);
}

export function renderOpportunities(
  options: { onRequestLetter?: (entry: BoardEntry) => void } = {},
) {
  return html`<adminbot-opportunities-view
    .onRequestLetter=${options.onRequestLetter}
  ></adminbot-opportunities-view>`;
}
