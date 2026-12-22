// How one project reads in a list. All Projects and My Projects draw the same four things in the
// same places -- outcome, conference, step, due date -- so a reader learns the row once.
import { html, nothing } from "lit";
import { paperSteps } from "../data/paper-steps.ts";
import "../filter-bar.ts";
import { stepLabel } from "./model.ts";
import {
  countOutcomes,
  outcomeOf,
  PROJECT_OUTCOMES,
  projectFilterFields,
  readProjectFilters,
  venueLabelOf,
  type FacetSource,
  type ProjectFilters,
} from "./project-facets.ts";

/** Close enough that the date should stand out. */
const DUE_SOON_DAYS = 14;
const dueFormat = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});

export function renderOutcome(project: FacetSource) {
  const outcome = outcomeOf(project);
  const label = PROJECT_OUTCOMES.find((entry) => entry.value === outcome)!.label;
  return html`<span class="project-outcome project-outcome--${outcome}">${label}</span>`;
}

/** Where the paper is in the pipeline, as a filled bar and the step's name. */
export function renderStepBar(step: string) {
  const at = (paperSteps as readonly string[]).indexOf(step) + 1;
  return html`<span
    class="project-step"
    title=${at ? `Step ${at} of ${paperSteps.length}` : nothing}
  >
    <span class="project-step__name">${stepLabel(step)}</span>
    <span class="project-step__bar" aria-hidden="true"
      ><span style=${`inline-size: ${(at / paperSteps.length) * 100}%`}></span
    ></span>
  </span>`;
}

/** The deadline still ahead of an undecided paper. A date that has passed is not a due date. */
export function renderDue(project: FacetSource & { deadline?: string }, now = Date.now()) {
  const at = project.deadline ? Date.parse(project.deadline) : Number.NaN;
  const days = Math.ceil((at - now) / 86_400_000);
  if (!Number.isFinite(at) || days < 0 || outcomeOf(project) !== "writing") {
    return html`<span class="project-due"></span>`;
  }
  return html`<span
    class="project-due ${days <= DUE_SOON_DAYS ? "project-due--soon" : ""}"
    title=${days === 0 ? "Due today" : `Due in ${days} ${days === 1 ? "day" : "days"}`}
    >Due ${dueFormat.format(at)}</span
  >`;
}

/** Outcome, conference, step, due: the right-hand columns of a row. */
export function renderProjectFacts(project: FacetSource & { deadline?: string }) {
  const venue = venueLabelOf(project);
  return html`<span class="project-row__facts">
    ${renderOutcome(project)}
    <span class="project-venue ${venue ? "" : "is-empty"}">${venue || "No conference"}</span>
    ${renderStepBar(project.current_step)} ${renderDue(project)}
  </span>`;
}

/**
 * The quick outcome filters, the search box and the Filters panel. For administrators only: the
 * caller decides, because only it knows who is looking.
 */
export function renderProjectFilterBar(params: {
  projects: readonly FacetSource[];
  filters: ProjectFilters;
  query: string;
  searchLabel: string;
  placeholder: string;
  searchTestId?: string;
  onQuery: (query: string) => void;
  onFilters: (filters: ProjectFilters) => void;
}) {
  const { projects, filters } = params;
  const counts = countOutcomes(projects);
  const pick = (outcome: ProjectFilters["outcome"]) =>
    params.onFilters({ ...filters, outcome: filters.outcome === outcome ? undefined : outcome });
  return html`<form
    class="project-filters"
    data-testid="project-filters"
    @submit=${(event: Event) => event.preventDefault()}
    @input=${(event: Event) => {
      if (event.target instanceof HTMLInputElement) {
        params.onQuery(event.target.value);
      }
    }}
    @change=${(event: Event) => {
      if (!(event.target instanceof HTMLInputElement)) {
        params.onFilters(readProjectFilters(event.currentTarget as HTMLFormElement, filters));
      }
    }}
  >
    <div class="project-outcomes" role="group" aria-label="Outcome">
      <button
        type="button"
        class="project-outcomes__pick"
        aria-pressed=${filters.outcome ? "false" : "true"}
        @click=${() => pick(undefined)}
      >
        All <span class="ab-num">${projects.length}</span>
      </button>
      ${PROJECT_OUTCOMES.map(
        ({ value, label }) =>
          html`<button
            type="button"
            class="project-outcomes__pick project-outcomes__pick--${value}"
            data-testid=${`project-outcome-${value}`}
            aria-pressed=${filters.outcome === value ? "true" : "false"}
            ?disabled=${counts[value] === 0 && filters.outcome !== value}
            @click=${() => pick(value)}
          >
            ${label} <span class="ab-num">${counts[value]}</span>
          </button>`,
      )}
    </div>
    <adminbot-filter-bar
      search-label=${params.searchLabel}
      placeholder=${params.placeholder}
      search-testid=${params.searchTestId ?? nothing}
      .searchValue=${params.query}
      .fields=${projectFilterFields(projects, filters)}
    ></adminbot-filter-bar>
  </form>`;
}
