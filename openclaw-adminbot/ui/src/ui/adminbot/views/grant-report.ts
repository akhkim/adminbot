// Control UI view for the Grant Report tab: the lab's papers on two maps, and the track-record
// blocks the proposal needs.
//
// Reads the live paper store, so the report tracks the database rather than a file somebody has to
// remember to edit -- a paper added to AdminBot shows up here on the next render. What it cannot
// read is where a paper belongs on the safety taxonomy, which is a judgment call; resolve.ts places
// what it can and marks the rest, and every surface below distinguishes a curated placement from a
// guess. A guess that reaches a funder looking like a considered claim is the failure mode this
// whole screen is arranged to prevent.
//
// Three panels, because compiling a grant report is three different questions: what kind of safety
// work do we do (Areas), what have we already done for each thing we are asking money for
// (Track record), and what did neither map catch, plus what still needs a human (Coverage).
import { html, nothing, LitElement } from "lit";
import { property } from "lit/decorators.js";
import type { AdminBotPaperRecord } from "../controllers/admin.ts";
import {
  SAFETY_AREAS,
  SAFETY_AREA_BY_ID,
  SOURCE,
  TAXONOMY_FRAMING,
  type SafetyAreaId,
} from "../grant-report/areas.ts";
import {
  areaCounts,
  areaMapMarkdown,
  areaMixForSection,
  fullReportMarkdown,
  papersForArea,
  papersForSection,
  pipelinePapers,
  sectionMarkdown,
  sectionsInProposal,
  unclassifiedPapers,
  unmappedPapers,
} from "../grant-report/linkage.ts";
import {
  ALL_SECTION_BY_ID,
  DEFAULT_PROPOSAL,
  PROPOSALS,
  type GrantProposal,
} from "../grant-report/proposals.ts";
import { needsReview, resolvePapers, type ClassifiedPaper } from "../grant-report/resolve.ts";
import type { GrantSection } from "../grant-report/sections.ts";

type Panel = "areas" | "track" | "coverage";

const PANEL_LABELS: Record<Panel, string> = {
  areas: "Area map",
  track: "Track record",
  coverage: "Coverage",
};

// One hue per area, in the order the review lists them. Deliberately not the urgency ramp the
// deadlines and opportunities boards use -- nothing here is more urgent than anything else, so the
// colors are identity, not severity.
const AREA_COLORS: Record<SafetyAreaId, string> = {
  alignment: "#e2725b",
  control: "#e0a458",
  whiteBox: "#5fb6d4",
  evals: "#7d9de0",
  construction: "#9b8ad4",
  aiSolve: "#5fc9a0",
};

/** Papers listed before "Show all": the whole list is in the copied table, so the page need not
 * scroll through every paper to reach it. */
const PAPER_PREVIEW = 20;

function copyToClipboard(text: string): void {
  void navigator.clipboard?.writeText(text);
}

class AdminbotGrantReportView extends LitElement {
  /** The live store's papers. Empty until the AdminBot load lands, which is a real render state. */
  @property({ attribute: false }) records: readonly AdminBotPaperRecord[] = [];

  private panel: Panel = "areas";
  private proposal: GrantProposal = DEFAULT_PROPOSAL;
  private areaFilter: SafetyAreaId | null = null;
  private openSections = new Set<string>();
  private copied: string | null = null;
  private showAllPapers = false;

  protected override createRenderRoot(): HTMLElement {
    return this;
  }

  private select(panel: Panel): void {
    this.panel = panel;
    this.requestUpdate();
  }

  private selectProposal(proposal: GrantProposal): void {
    this.proposal = proposal;
    // Section ids differ between proposals, so open state from one would only hide the other's.
    this.openSections = new Set();
    this.requestUpdate();
  }

  private toggleArea(area: SafetyAreaId): void {
    this.areaFilter = this.areaFilter === area ? null : area;
    this.showAllPapers = false;
    this.requestUpdate();
  }

  private toggleSection(id: string): void {
    if (this.openSections.has(id)) {
      this.openSections.delete(id);
    } else {
      this.openSections.add(id);
    }
    this.requestUpdate();
  }

  // The confirmation is per-button rather than global: with a copy button on every section, one
  // shared "Copied" flag would light up the wrong row.
  private copy(key: string, text: string): void {
    copyToClipboard(text);
    this.copied = key;
    this.requestUpdate();
    setTimeout(() => {
      if (this.copied === key) {
        this.copied = null;
        this.requestUpdate();
      }
    }, 1600);
  }

  private renderCopyButton(key: string, text: string, label = "Copy markdown") {
    return html`
      <button class="gr-copy" @click=${() => this.copy(key, text)}>
        ${this.copied === key ? "Copied" : label}
      </button>
    `;
  }

  private renderAreaChips(paper: ClassifiedPaper) {
    if (paper.areas.length === 0) {
      return html`<span class="gr-chip gr-chip-none">no area</span>`;
    }
    return paper.areas.map(
      (id) => html`
        <span class="gr-chip" style=${`--c:${AREA_COLORS[id]}`}>${SAFETY_AREA_BY_ID[id].name}</span>
      `,
    );
  }

  private renderPaperRow(paper: ClassifiedPaper) {
    return html`
      <div class=${`gr-paper ${paper.origin === "curated" ? "" : "is-unconfirmed"}`}>
        <div class="gr-paper-head">
          <span class="gr-paper-title" title=${paper.title}>
            ${paper.link
              ? html`<a href=${paper.link} target="_blank" rel="noopener">${paper.title}</a>`
              : paper.title}
          </span>
          ${paper.origin === "inferred"
            ? html`<span
                class="gr-chip gr-chip-warn"
                title="Placed by keyword rule, not by a person"
                >inferred — confirm</span
              >`
            : nothing}
          ${paper.origin === "unclassified"
            ? html`<span class="gr-chip gr-chip-warn">needs placing</span>`
            : nothing}
          ${paper.fromSnapshot && !paper.published
            ? html`<span class="gr-chip gr-chip-quiet" title="On the sheet, no PaperPublish record"
                >sheet only</span
              >`
            : nothing}
          ${paper.published ? html`<span class="gr-chip gr-chip-quiet">published</span>` : nothing}
        </div>
        <div class="gr-paper-meta">
          ${paper.venue ? html`<span>${paper.venue}</span>` : nothing}
          ${paper.authors
            ? html`<span class="gr-authors" title=${paper.authors}>${paper.authors}</span>`
            : nothing}
        </div>
        <div class="gr-chips">
          ${this.renderAreaChips(paper)}
          ${sectionsInProposal(paper, this.proposal).map(
            (id) =>
              html`<span class="gr-chip gr-chip-sec" title=${ALL_SECTION_BY_ID[id]?.title ?? id}
                >${ALL_SECTION_BY_ID[id]?.number ?? id}</span
              >`,
          )}
        </div>
        ${paper.alsoListedAs
          ? html`<div class="gr-note">Also on the sheet as: ${paper.alsoListedAs}</div>`
          : nothing}
      </div>
    `;
  }

  private renderReviewBanner(papers: readonly ClassifiedPaper[]) {
    const pending = needsReview(papers);
    if (pending.length === 0) {
      return nothing;
    }
    return html`
      <div class="gr-banner">
        <strong>${pending.length}</strong> of ${papers.length} papers are placed by keyword rule,
        not by a person, and are marked as a guess in the export.
        <button class="gr-copy" @click=${() => this.select("coverage")}>Review them</button>
      </div>
    `;
  }

  private renderAreas(papers: readonly ClassifiedPaper[]) {
    const counts = areaCounts(papers);
    const byId = new Map(counts.map((row) => [row.area, row.count]));
    const shown = this.areaFilter ? papersForArea(papers, this.areaFilter) : papers;
    return html`
      ${this.renderReviewBanner(papers)}
      <div class="gr-area-grid">
        ${SAFETY_AREAS.map((area) => {
          const active = this.areaFilter === area.id;
          return html`
            <button
              class=${`gr-area ${active ? "is-active" : ""}`}
              style=${`--c:${AREA_COLORS[area.id]}`}
              aria-pressed=${active ? "true" : "false"}
              @click=${() => this.toggleArea(area.id)}
            >
              <div class="gr-area-head">
                <span class="gr-area-name">${area.name}</span>
                ${byId.get(area.id)
                  ? html`<span class="gr-area-count">${byId.get(area.id)}</span>`
                  : nothing}
              </div>
              <div class="gr-area-gloss">${area.gloss}</div>
              <div class="gr-area-tech">${area.techniques.join(" · ")}</div>
            </button>
          `;
        })}
      </div>
      <div class="gr-listhead">
        <span>
          ${this.areaFilter
            ? `${shown.length} in ${SAFETY_AREA_BY_ID[this.areaFilter].name}`
            : `All ${shown.length} papers`}
        </span>
        <span class="gr-listhead-right">
          ${this.areaFilter
            ? html`<button class="gr-copy" @click=${() => this.toggleArea(this.areaFilter!)}>
                Clear filter
              </button>`
            : nothing}
          ${this.renderCopyButton("area-map", areaMapMarkdown(papers, this.proposal), "Copy table")}
        </span>
      </div>
      <div class="gr-papers">
        ${(this.showAllPapers ? shown : shown.slice(0, PAPER_PREVIEW)).map((paper) =>
          this.renderPaperRow(paper),
        )}
      </div>
      ${!this.showAllPapers && shown.length > PAPER_PREVIEW
        ? html`<button
            class="gr-copy gr-show-all"
            @click=${() => {
              this.showAllPapers = true;
              this.requestUpdate();
            }}
          >
            Show all ${shown.length}
          </button>`
        : nothing}
    `;
  }

  private renderSection(papers: readonly ClassifiedPaper[], section: GrantSection) {
    const open = this.openSections.has(section.id);
    const inSection = papersForSection(papers, section.id);
    const mix = areaMixForSection(papers, section.id);
    return html`
      <div class=${`gr-section gr-depth-${section.depth}`}>
        <button class="gr-section-head" @click=${() => this.toggleSection(section.id)}>
          <span class="gr-caret">${open ? "▾" : "▸"}</span>
          ${section.number
            ? html`<span class="gr-section-number">${section.number}</span>`
            : nothing}
          <span class="gr-section-title">${section.title}</span>
          <span class="gr-section-count">${inSection.length}</span>
        </button>
        ${open
          ? html`
              <div class="gr-section-body">
                <p class="gr-summary">${section.summary}</p>
                ${this.proposal.areaMix
                  ? html`<div class="gr-mix">
                      ${mix.map(
                        (row) => html`
                          <span class="gr-chip" style=${`--c:${AREA_COLORS[row.area]}`}>
                            ${row.name} ${row.count}
                          </span>
                        `,
                      )}
                    </div>`
                  : nothing}
                <div class="gr-tr">
                  <div class="gr-tr-head">
                    <h4>Track record</h4>
                    ${this.renderCopyButton(`sec-${section.id}`, sectionMarkdown(section))}
                  </div>
                  <p class="gr-tr-lede">${section.trackRecord.lede}</p>
                  <ul class="gr-tr-list">
                    ${section.trackRecord.bullets.map(
                      (bullet) => html`
                        <li>
                          <strong>${bullet.label}</strong>${bullet.links?.length
                            ? html` (${bullet.links.map(
                                (link, index) =>
                                  html`${index > 0 ? ", " : ""}<a
                                      href=${link.href}
                                      target="_blank"
                                      rel="noopener"
                                      >${link.text}</a
                                    >`,
                              )})`
                            : nothing}:
                          ${bullet.detail}
                        </li>
                      `,
                    )}
                  </ul>
                </div>
                <details class="gr-evidence">
                  <summary>${inSection.length} papers assigned here</summary>
                  <div class="gr-papers">
                    ${inSection.map((paper) => this.renderPaperRow(paper))}
                  </div>
                </details>
              </div>
            `
          : nothing}
      </div>
    `;
  }

  private renderTrack(papers: readonly ClassifiedPaper[]) {
    const sections = this.proposal.sections;
    return html`
      <div class="gr-listhead">
        <span>
          ${this.proposal.id === "eurosafe"
            ? "One track-record block per section of Part 1, in the shape Part 2.3 already uses."
            : "One track-record block per theme, until the proposal's own headings arrive."}
          The prose is written by hand; the paper counts beside it are live.
        </span>
        <span class="gr-listhead-right">
          <button
            class="gr-copy"
            @click=${() => {
              const allOpen = this.openSections.size === sections.length;
              this.openSections = allOpen
                ? new Set()
                : new Set(sections.map((section) => section.id));
              this.requestUpdate();
            }}
          >
            ${this.openSections.size === sections.length ? "Collapse all" : "Expand all"}
          </button>
          ${this.renderCopyButton(
            "full",
            fullReportMarkdown(papers, this.proposal),
            "Copy full report",
          )}
        </span>
      </div>
      <div class="gr-sections">
        ${sections.map((section) => this.renderSection(papers, section))}
      </div>
    `;
  }

  private renderCoverage(papers: readonly ClassifiedPaper[]) {
    const pipeline = pipelinePapers(papers);
    const pending = needsReview(papers);
    const unmapped = unmappedPapers(papers, this.proposal);
    const leaves = this.proposal.sections.filter((section) => section.depth > 2);
    const unclassified = unclassifiedPapers(papers);
    const live = papers.filter((paper) => !paper.fromSnapshot);
    const stats = [
      { label: "Papers in the report", value: pipeline.length },
      { label: "From the live store", value: live.length },
      { label: "Awaiting confirmation", value: pending.length },
      { label: "Unclaimed by the agenda", value: unmapped.length },
    ];
    const maxCount = Math.max(
      1,
      ...leaves.map((section) => papersForSection(papers, section.id).length),
    );
    return html`
      <div class="gr-stats">
        ${stats
          .filter((stat) => stat.value > 0)
          .map(
            (stat) => html`
              <div class="gr-stat">
                <div class="gr-stat-value">${stat.value}</div>
                <div class="gr-stat-label">${stat.label}</div>
              </div>
            `,
          )}
      </div>
      ${pending.length > 0
        ? html`
            <h4 class="gr-h4">Awaiting confirmation</h4>
            <div class="gr-papers">${pending.map((paper) => this.renderPaperRow(paper))}</div>
          `
        : nothing}
      <h4 class="gr-h4">Papers per proposal section</h4>
      <div class="gr-bars">
        ${leaves.map((section) => {
          const count = papersForSection(papers, section.id).length;
          return html`
            <div class="gr-bar-row">
              <span class="gr-bar-label">${section.number} ${section.title}</span>
              <span class="gr-bar-track">
                <span class="gr-bar-fill" style=${`width:${(count / maxCount) * 100}%`}></span>
              </span>
              <span class="gr-bar-value">${count}</span>
            </div>
          `;
        })}
      </div>
      ${unmapped.length > 0
        ? html`
            <h4 class="gr-h4">Lab output the technical agenda does not claim</h4>
            <div class="gr-papers">${unmapped.map((paper) => this.renderPaperRow(paper))}</div>
          `
        : nothing}
      ${unclassified.length > 0
        ? html`
            <h4 class="gr-h4">Outside the six-area taxonomy</h4>
            <div class="gr-papers">${unclassified.map((paper) => this.renderPaperRow(paper))}</div>
          `
        : nothing}
    `;
  }

  override render() {
    const papers = resolvePapers(this.records);
    return html`
      <style>
        .grant-report-view {
          padding: 0 0 var(--space-6, 24px);
        }
        .gr-prov {
          color: var(--muted, #66799a);
          font-size: 11.5px;
          margin: 0 0 var(--space-4, 16px);
          max-width: 90ch;
          line-height: 1.6;
        }
        .gr-prov a {
          color: inherit;
        }
        .gr-about {
          margin-bottom: var(--space-3, 12px);
        }
        .gr-about summary {
          color: var(--muted, #9fb0cc);
          font-size: 12.5px;
          cursor: pointer;
          margin-bottom: var(--space-2, 8px);
        }
        .gr-banner {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: var(--space-2, 8px);
          padding: var(--space-2, 8px) var(--space-3, 12px);
          margin-bottom: var(--space-4, 16px);
          border: 1px solid var(--warn, #e0a458);
          border-radius: var(--radius-lg, 8px);
          background: color-mix(in srgb, var(--warn, #e0a458) 8%, transparent);
          color: var(--text, #d7e2f4);
          font-size: 12.5px;
          line-height: 1.6;
        }
        .gr-panels {
          display: flex;
          flex-wrap: wrap;
          gap: var(--space-2, 8px);
          margin-bottom: var(--space-4, 16px);
        }
        .gr-panel-tab {
          padding: var(--space-1, 4px) var(--space-3, 12px);
          border: 1px solid var(--border, #26324a);
          border-radius: 999px;
          background: var(--bg-elevated, #141b2b);
          color: var(--text, #d7e2f4);
          font-size: 13px;
          cursor: pointer;
        }
        .gr-panel-tab.is-active {
          border-color: var(--accent, #4f8cff);
          color: var(--accent, #4f8cff);
        }
        /* The proposal is a different kind of choice from the panel: it changes what every panel
           reports against. So it gets its own row, its own label and a segmented control, rather
           than a second row of pills that reads as more tabs. The row itself is not boxed. */
        .gr-proposal-bar {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: var(--space-2, 8px) var(--space-3, 12px);
          margin-bottom: var(--space-4, 16px);
        }
        .gr-proposal-label {
          color: var(--muted, #9fb0cc);
          font-size: 11px;
          letter-spacing: 0.06em;
          text-transform: uppercase;
        }
        .gr-seg {
          display: inline-flex;
          padding: 2px;
          border: 1px solid var(--border, #26324a);
          border-radius: var(--radius-lg, 8px);
          background: var(--bg, #0b111c);
        }
        .gr-proposal-tab {
          padding: var(--space-1, 4px) var(--space-4, 16px);
          border: 0;
          border-radius: 6px;
          background: transparent;
          color: var(--muted, #9fb0cc);
          font-size: 13px;
          font-weight: 500;
          cursor: pointer;
        }
        .gr-proposal-tab.is-active {
          background: var(--accent, #4f8cff);
          color: var(--accent-foreground, #fff);
        }
        .gr-proposal-note {
          flex: 1 1 260px;
          color: var(--muted, #9fb0cc);
          font-size: 12px;
        }
        .gr-proposal-note a {
          color: inherit;
        }
        .gr-area-grid {
          display: grid;
          grid-template-columns: repeat(auto-fit, minmax(min(260px, 100%), 1fr));
          column-gap: var(--space-6, 24px);
          margin-bottom: var(--space-5, 20px);
          border-top: 1px solid var(--border, #26324a);
        }
        /* The area's color lives in its heading and its chips, not in a border down the side: six
           cards each wearing a colored edge reads as decoration, and the selected one then has no
           stronger state left to move to. Selection is what the border is for here. */
        /* Rows on hairlines rather than six boxed cards: the selected area is underlined in its
           own colour, which is the one state the row needs to show. */
        .gr-area {
          min-width: 0;
          text-align: left;
          padding: var(--space-3, 12px) 0;
          border: 0;
          border-bottom: 1px solid var(--border, #26324a);
          border-radius: 0;
          background: transparent;
          color: var(--text, #d7e2f4);
          cursor: pointer;
        }
        .gr-area:hover .gr-area-name {
          text-decoration: underline;
        }
        .gr-area.is-active {
          box-shadow: inset 0 -2px 0 var(--c);
        }
        .gr-area-head {
          display: flex;
          align-items: baseline;
          justify-content: space-between;
          gap: 8px;
        }
        .gr-area-name {
          color: color-mix(in srgb, var(--text) 75%, var(--c));
          font-weight: 600;
          font-size: 14px;
        }
        .gr-area-count {
          font-variant-numeric: tabular-nums;
          font-size: 13px;
          color: var(--muted, #9fb0cc);
        }
        .gr-area-gloss {
          color: var(--muted, #9fb0cc);
          font-size: 12px;
          font-style: italic;
          margin: var(--space-1, 4px) 0 var(--space-2, 8px);
        }
        .gr-area-tech {
          color: var(--muted, #66799a);
          font-size: 11.5px;
          line-height: 1.55;
        }
        .gr-listhead {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          justify-content: space-between;
          gap: var(--space-2, 8px);
          margin-bottom: var(--space-2, 8px);
          color: var(--muted, #9fb0cc);
          font-size: 12.5px;
        }
        .gr-listhead-right {
          display: inline-flex;
          flex-wrap: wrap;
          gap: var(--space-2, 8px);
        }
        .gr-copy {
          padding: var(--space-1, 4px) var(--space-3, 12px);
          border: 1px solid var(--border, #26324a);
          border-radius: 999px;
          background: transparent;
          color: var(--muted, #9fb0cc);
          font-size: 11.5px;
          cursor: pointer;
          white-space: nowrap;
        }
        .gr-show-all {
          margin-top: var(--space-3, 12px);
        }
        .gr-copy:hover {
          color: var(--accent, #4f8cff);
          border-color: var(--accent, #4f8cff);
        }
        /* Papers are rows under a hairline, flush with the list heading (ui/DESIGN.md). */
        .gr-papers {
          display: flex;
          flex-direction: column;
        }
        .gr-paper {
          padding: var(--space-3, 12px) 0;
          border-top: 1px solid var(--border, #26324a);
        }
        .gr-paper.is-unconfirmed {
          border-top-style: dashed;
        }
        .gr-paper-head {
          display: flex;
          align-items: baseline;
          gap: 8px;
          flex-wrap: wrap;
        }
        /* Long titles and author lists stop at two lines and one; the full text is on hover and
           in the copied table, so one paper never takes a screen to itself. */
        .gr-paper-title {
          font-size: 13.5px;
          min-width: 0;
          display: -webkit-box;
          -webkit-box-orient: vertical;
          -webkit-line-clamp: 2;
          overflow: hidden;
        }
        .gr-paper-title a {
          color: inherit;
        }
        .gr-paper-meta {
          display: flex;
          gap: var(--space-1, 4px) var(--space-3, 12px);
          flex-wrap: wrap;
          color: var(--muted, #9fb0cc);
          font-size: 11.5px;
          margin-top: var(--space-1, 4px);
        }
        .gr-authors {
          color: var(--muted, #66799a);
          min-width: 0;
          max-width: 100%;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .gr-chips {
          display: flex;
          flex-wrap: wrap;
          gap: var(--space-1, 4px);
          margin-top: var(--space-2, 8px);
        }
        .gr-chip {
          padding: 1px 8px;
          border-radius: 999px;
          border: 1px solid var(--c, #26324a);
          color: color-mix(in srgb, var(--text) 75%, var(--c, var(--muted)));
          font-size: 10.5px;
          white-space: nowrap;
        }
        .gr-chip-sec {
          --c: var(--muted, #66799a);
          font-variant-numeric: tabular-nums;
        }
        .gr-chip-none,
        .gr-chip-quiet {
          --c: var(--muted, #66799a);
        }
        .gr-chip-warn {
          --c: var(--warn, #e0a458);
        }
        .gr-note {
          color: var(--muted, #66799a);
          font-size: 11px;
          margin-top: var(--space-1, 4px);
        }
        /* Proposal sections fold open as rows under a hairline; depth is shown by indent alone. */
        .gr-sections {
          display: flex;
          flex-direction: column;
        }
        .gr-section {
          border-top: 1px solid var(--border, #26324a);
        }
        .gr-depth-3 {
          margin-left: var(--space-4, 16px);
        }
        .gr-depth-4 {
          margin-left: var(--space-8, 32px);
        }
        .gr-section-head {
          display: flex;
          align-items: center;
          gap: var(--space-2, 8px);
          width: 100%;
          padding: var(--space-3, 12px) 0;
          border: 0;
          background: transparent;
          color: var(--text, #d7e2f4);
          font-size: 13.5px;
          text-align: left;
          cursor: pointer;
        }
        .gr-caret {
          color: var(--muted, #66799a);
          font-size: 11px;
        }
        .gr-section-number {
          color: var(--accent, #4f8cff);
          font-size: 12px;
          white-space: nowrap;
        }
        .gr-section-title {
          flex: 1;
        }
        .gr-section-count {
          color: var(--muted, #66799a);
          font-size: 12px;
          font-variant-numeric: tabular-nums;
        }
        .gr-section-body {
          padding: 0 0 var(--space-4, 16px) var(--space-5, 20px);
        }
        .gr-summary {
          color: var(--muted, #9fb0cc);
          font-size: 12.5px;
          margin: 0 0 var(--space-2, 8px);
          max-width: 80ch;
        }
        .gr-mix {
          display: flex;
          flex-wrap: wrap;
          gap: var(--space-1, 4px);
          margin-bottom: var(--space-3, 12px);
        }
        .gr-tr {
          border-left: 2px solid var(--accent, #4f8cff);
          padding-left: var(--space-3, 12px);
          margin-bottom: var(--space-3, 12px);
        }
        .gr-tr-head {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
        }
        .gr-tr-head h4 {
          margin: 0;
          font-size: 12px;
          text-transform: uppercase;
          letter-spacing: 0.06em;
          color: var(--accent, #4f8cff);
        }
        .gr-tr-lede {
          font-size: 13px;
          margin: 8px 0;
          max-width: 82ch;
        }
        .gr-tr-list {
          margin: 0;
          padding-left: 18px;
          display: flex;
          flex-direction: column;
          gap: 7px;
        }
        .gr-tr-list li {
          font-size: 12.5px;
          line-height: 1.6;
          max-width: 84ch;
        }
        .gr-tr-list a {
          color: var(--accent, #4f8cff);
        }
        .gr-evidence summary {
          color: var(--muted, #66799a);
          font-size: 12px;
          cursor: pointer;
          margin-bottom: 8px;
        }
        .gr-stats {
          display: grid;
          grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
          gap: var(--space-4, 16px);
          margin-bottom: var(--space-5, 20px);
        }
        /* A figure and its label; whitespace separates the stats, not a tile. */
        .gr-stat {
          min-width: 0;
        }
        .gr-stat-value {
          font-size: 24px;
          font-variant-numeric: tabular-nums;
        }
        .gr-stat-label {
          color: var(--muted, #9fb0cc);
          font-size: 11.5px;
          margin-top: 2px;
        }
        .gr-h4 {
          font-size: 13px;
          margin: var(--space-6, 24px) 0 var(--space-2, 8px);
        }
        .gr-bars {
          display: flex;
          flex-direction: column;
          gap: 5px;
          margin-bottom: 8px;
        }
        .gr-bar-row {
          display: grid;
          grid-template-columns: minmax(120px, 320px) 1fr 32px;
          align-items: center;
          gap: 10px;
          font-size: 12px;
        }
        .gr-bar-label {
          color: var(--muted, #9fb0cc);
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .gr-bar-track {
          height: 8px;
          border-radius: 999px;
          background: var(--border, #26324a);
          overflow: hidden;
        }
        .gr-bar-fill {
          display: block;
          height: 100%;
          background: var(--accent, #4f8cff);
        }
        .gr-bar-value {
          text-align: right;
          font-variant-numeric: tabular-nums;
          color: var(--muted, #66799a);
        }
        @media (max-width: 640px) {
          .gr-depth-3,
          .gr-depth-4 {
            margin-left: 0;
          }
          .gr-section-body {
            padding-left: 0;
          }
          .gr-bar-row {
            grid-template-columns: 1fr 60px;
          }
          .gr-bar-track {
            display: none;
          }
        }
      </style>
      <section class="grant-report-view">
        <!-- Where the numbers come from is what a funder asks second, not first: one fold, closed. -->
        <details class="gr-about" data-testid="grant-report-sources">
          <summary>Sources</summary>
          <p class="gr-prov">${TAXONOMY_FRAMING}</p>
          <p class="gr-prov">
            Papers are read live from the AdminBot store and unioned with the
            <code>${SOURCE.sheet.tab}</code> tab of
            <a href=${SOURCE.sheet.url} target="_blank" rel="noopener">${SOURCE.sheet.title}</a>
            as of ${SOURCE.compiledOn}, so a paper on the sheet but not yet in AdminBot still
            counts. Areas follow
            <a href=${SOURCE.taxonomy.url} target="_blank" rel="noopener"
              >${SOURCE.taxonomy.title}</a
            >
            (${SOURCE.taxonomy.attribution}). Where a paper sits is a human judgment; anything the
            rules guessed is labelled.
          </p>
        </details>
        <div class="gr-proposal-bar">
          <span class="gr-proposal-label">Reporting against</span>
          <div class="gr-seg" role="tablist" aria-label="Proposal">
            ${PROPOSALS.map((proposal) => {
              const selected = this.proposal.id === proposal.id;
              return html`
                <button
                  class=${`gr-proposal-tab ${selected ? "is-active" : ""}`}
                  role="tab"
                  aria-selected=${selected ? "true" : "false"}
                  @click=${() => this.selectProposal(proposal)}
                >
                  ${proposal.label}
                </button>
              `;
            })}
          </div>
          <span class="gr-proposal-note">
            ${this.proposal.url
              ? html`<a href=${this.proposal.url} target="_blank" rel="noopener"
                  >${this.proposal.title}</a
                >`
              : this.proposal.title}.
            ${this.proposal.note}
          </span>
        </div>
        <div class="gr-panels" role="tablist">
          ${(Object.keys(PANEL_LABELS) as Panel[]).map((panel) => {
            const selected = this.panel === panel;
            return html`
              <button
                class=${`gr-panel-tab ${selected ? "is-active" : ""}`}
                role="tab"
                aria-selected=${selected ? "true" : "false"}
                @click=${() => this.select(panel)}
              >
                ${PANEL_LABELS[panel]}
              </button>
            `;
          })}
        </div>
        ${this.panel === "areas" ? this.renderAreas(papers) : nothing}
        ${this.panel === "track" ? this.renderTrack(papers) : nothing}
        ${this.panel === "coverage" ? this.renderCoverage(papers) : nothing}
      </section>
    `;
  }
}

if (!customElements.get("adminbot-grant-report-view")) {
  customElements.define("adminbot-grant-report-view", AdminbotGrantReportView);
}

export function renderGrantReport(props: { papers: readonly AdminBotPaperRecord[] }) {
  return html`<adminbot-grant-report-view .records=${props.papers}></adminbot-grant-report-view>`;
}
