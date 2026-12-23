// The list at /my-work: one row per active project, saying where the paper is aimed
// and what is next on it. Opening a row goes to the project's own page.
//
// Around the rows sits what is addressed to the reader across all of their papers: adding a
// project, the decision banners, the blocker roll-up, what the last write or nudge did, the papers
// that are not active right now (finished, rejected, dormant), the ones hidden from this list, and
// the two whole-page drawings -- the flat view and the sheet -- for working across every paper at
// once.
import "../paper-visibility.ts";
import { html, nothing } from "lit";
import { t } from "../../../i18n/index.ts";
import { renderSkeleton } from "../../loading/skeleton.ts";
import type { AdminBotPaperRecord } from "../controllers/admin.ts";
import { clearHiddenPapers, partitionHiddenPapers, readHiddenPapers } from "../hidden-papers.ts";
import { partitionByCompletion } from "../paper-completion.ts";
import { PAPER_GRID_THRESHOLD } from "../paper-grid.ts";
import { renderAddButton, renderAddForm } from "./add-form.ts";
import { renderBlockerBoard } from "./blocker-report.ts";
import { renderDecisionBanners } from "./decisions.ts";
import {
  projectsListMode,
  renderListMode,
  setProjectsListMode,
  type ProjectsListMode,
} from "./full-views.ts";
import { renderListFilters, renderListMore, renderListSearch, windowLists } from "./list-window.ts";
import { sortedProjects, navigateToProject, ownPapers, type ProjectSummary } from "./model.ts";
import type { ProjectsNavState } from "./nav.ts";
import { renderOutstanding } from "./progress.ts";
import { renderProjectFacts } from "./project-row.ts";
import { renderSocialQueue } from "./social-queue.ts";
import type { PaperWorkspaceProps } from "./workspace.ts";

/** Ready to-dos named on a row; the rest are a count. */
const TODOS_ON_ROW = 2;

type OverviewState = ProjectsNavState & { myProjectsLoading: boolean };

/** What to do on this project now, or why there is nothing to do. */
function renderNext(project: ProjectSummary) {
  const ready = project.todos.filter((todo) => todo.ready);
  if (ready.length === 0) {
    return project.todos.length
      ? html`<span>Waiting for: ${project.todos[0]!.label}</span>`
      : html`<span>Nothing open. Everything is in.</span>`;
  }
  const more = ready.length - TODOS_ON_ROW;
  return html`<span class="project-row__next"
    >Next:
    ${ready
      .slice(0, TODOS_ON_ROW)
      .map((todo) => todo.label)
      .join(", ")}${more > 0 ? ` and ${more} more` : ""}</span
  >`;
}

function renderCard(project: ProjectSummary) {
  return html`
    <span class="project-row__title">${project.title}</span>
    ${renderProjectFacts(project)}
    <span class="project-row__sub">
      ${renderNext(project)}
      <span class="project-row__filed" data-testid=${`project-card-meta-${project.paper_id}`}
        ><span class="ab-num">${project.provided_count}/${project.required_count}</span> filed</span
      >
    </span>
  `;
}

function projectLink(
  state: OverviewState,
  paperId: string,
  className: string,
  testId: string,
  body: unknown,
) {
  return html`<a
    class=${className}
    href=${`${state.basePath}/my-work/${encodeURIComponent(paperId)}`}
    data-testid=${testId}
    @click=${(event: MouseEvent) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) {
        return;
      }
      event.preventDefault();
      navigateToProject(state, paperId);
    }}
    >${body}</a
  >`;
}

/**
 * One row for a paper the card list leaves out. GET /my/projects lists active work only, so a
 * finished, rejected or dormant paper has no card -- but it is still the member's, still has a page,
 * and a rejected one is waiting for a new venue. The status line is the service's own overview row.
 */
function renderOtherRow(
  state: OverviewState,
  props: PaperWorkspaceProps,
  paper: AdminBotPaperRecord,
) {
  const row = props.overview.find((candidate) => candidate.paper_id === paper.id);
  return html`<li class="projects__other" data-testid=${`my-work-item-${paper.id}`}>
    ${projectLink(
      state,
      paper.id,
      "project-row",
      `project-other-${paper.id}`,
      html`<span class="project-row__title">${paper.title}</span> ${renderProjectFacts(paper)}
        ${row
          ? html`<span class="project-row__sub"
              >${renderOutstanding(row, Boolean(paper.artifacts?.completed_at))}</span
            >`
          : nothing}`,
    )}
  </li>`;
}

function renderOtherPapers(
  state: OverviewState,
  props: PaperWorkspaceProps,
  others: AdminBotPaperRecord[],
) {
  if (others.length === 0) {
    return nothing;
  }
  // Finished papers stay on the page rather than disappearing: they are the record of what the lab
  // published, and a list that silently shrinks is how somebody loses a paper. Both groups are drawn
  // the same way -- open, under a heading -- because one list folded and its neighbour open made
  // readers guess which rule applied; length is handled by the shared window, not by folding.
  const { ongoing, completed } = partitionByCompletion(others);
  return html`<section class="projects__others" data-testid="projects-others">
    ${ongoing.length
      ? html`<h3 class="projects__others-title">Not active right now</h3>
          <ul class="projects__other-list">
            ${ongoing.map((paper) => renderOtherRow(state, props, paper))}
          </ul>`
      : nothing}
    ${completed.length
      ? html`<div data-testid="my-work-completed">
          <h3 class="projects__others-title">Completed</h3>
          <ul class="projects__other-list">
            ${completed.map((paper) => renderOtherRow(state, props, paper))}
          </ul>
        </div>`
      : nothing}
  </section>`;
}

function renderCards(
  state: OverviewState,
  props: PaperWorkspaceProps,
  projects: ProjectSummary[],
  others: AdminBotPaperRecord[],
  hiddenCount: number,
) {
  if (state.myProjectsError) {
    return html`<p class="my-work__error-line" role="alert" data-testid="projects-error">
        ${state.myProjectsError}
        <button
          type="button"
          class="btn btn--sm"
          @click=${() => {
            // Clearing the error is what lets the next render read the list again.
            state.myProjectsError = null;
            props.onRerender?.();
          }}
        >
          Try again
        </button>
      </p>
      ${renderOtherPapers(state, props, others)}`;
  }
  if (state.myProjects === null) {
    return renderSkeleton({
      count: 5,
      label: "Loading your projects…",
      testId: "projects-loading",
    });
  }
  // "No papers on file" is a claim about the paper list, so it waits for that list. With no active
  // project and the papers not read yet, an author of four papers was told they had none.
  const papersRead = Boolean(
    state.adminBotData?.papersLoadedAt || state.adminBotData?.ownPapersLoadedAt,
  );
  if (projects.length === 0 && others.length === 0 && hiddenCount === 0 && !papersRead) {
    if (state.adminBotError) {
      return html`<p class="my-work__error-line" role="alert" data-testid="projects-papers-error">
        Could not load your papers. Reload the page to try again.
      </p>`;
    }
    return renderSkeleton({
      count: 5,
      label: "Loading your projects…",
      testId: "projects-loading",
    });
  }
  const rerender = () => props.onRerender?.();
  const listed = windowLists(projects, others);
  return html`${projects.length === 0
    ? html`<p class="projects__empty" data-testid="my-work-empty">
        ${hiddenCount > 0 && others.length === 0
          ? t("myWork.hidden.allHidden")
          : others.length === 0
            ? // A member who has never filed a paper, or was never added to one, lands here: say
              // where papers come from rather than only that there are none.
              "No papers yet. Add a project, or ask the paper's lead to list you as an author."
            : "No active projects right now. Your other papers are below."}
      </p>`
    : html`<div class="project-rows">
        ${listed.first.map((project) =>
          projectLink(
            state,
            project.paper_id,
            "project-card project-row",
            `project-card-${project.paper_id}`,
            renderCard(project),
          ),
        )}
      </div>`}
  ${renderOtherPapers(state, props, listed.second)}
  ${renderListMore(listed.shown, listed.matched, rerender)}`;
}

const MODE_LABELS: Record<ProjectsListMode, string> = {
  cards: "List",
  sheet: "Sheet",
  flat: "All fields",
};

/**
 * One switch for the three drawings, with the current one marked. Three loose buttons named after
 * what they did ("Fill in as a spreadsheet", "View legacy view") did not say which view was open or
 * how to get back; a segmented switch answers both at a glance.
 */
function renderModeSwitch(mode: ProjectsListMode, count: number, rerender: () => void) {
  const modes: ProjectsListMode[] =
    count > PAPER_GRID_THRESHOLD ? ["cards", "sheet", "flat"] : ["cards", "flat"];
  if (count === 0) {
    return nothing;
  }
  return html`<div class="projects__modes" role="group" aria-label="View">
    ${modes.map(
      (option) =>
        html`<button
          type="button"
          class="projects__mode"
          data-testid=${option === "sheet"
            ? "my-work-open-grid"
            : option === "flat"
              ? "my-work-open-legacy"
              : "my-work-open-cards"}
          aria-pressed=${mode === option ? "true" : "false"}
          @click=${() => {
            setProjectsListMode(option);
            rerender();
          }}
        >
          ${MODE_LABELS[option]}
        </button>`,
    )}
  </div>`;
}

export function renderProjectsOverview(state: OverviewState, props: PaperWorkspaceProps) {
  const hiddenIds = readHiddenPapers(state.memberId);
  // Read once per render: this is synchronous storage, and a thirty-paper list would otherwise
  // parse the same JSON thirty times.
  const { visible, hidden: tucked } = partitionHiddenPapers(
    ownPapers(state, { sorted: true }),
    hiddenIds,
  );
  const projects = sortedProjects(state.myProjects ?? []).filter(
    (project) => !hiddenIds.has(project.paper_id),
  );
  const activeIds = new Set((state.myProjects ?? []).map((project) => project.paper_id));
  // Only meaningful once the active list is in: before that every paper would look inactive.
  const others =
    state.myProjects === null && !state.myProjectsError
      ? []
      : visible.filter((paper) => !activeIds.has(paper.id));
  // Everyone lands on the list. The key is the one the hidden-papers list reads, so both
  // preferences follow the same person.
  const mode = projectsListMode(state.memberId);
  const rerender = () => props.onRerender?.();
  const members = state.adminBotData?.members ?? [];
  return html`<section class="projects" data-testid="projects-overview">
    <!-- One header for every view, in two rows on a phone: what you see (view, add) and how you
         narrow it (search, hide). Each view drew its own search box under a header that already
         wrapped to two rows, so the first paper sat a third of a screen down. -->
    <header class="projects__head">
      ${renderModeSwitch(mode, visible.length, rerender)} ${renderAddButton(state, props)}
      ${props.viewerIsAdmin ? nothing : renderListSearch(visible.length, rerender)}
      ${visible.length
        ? html`<adminbot-paper-visibility
            class="projects__hide"
            .papers=${visible}
            .memberId=${props.memberId}
            @visibility-changed=${rerender}
          ></adminbot-paper-visibility>`
        : nothing}
    </header>
    ${state.myWorkProjectDraft !== null ? renderAddForm(state, props) : nothing}
    ${renderSocialQueue(visible, props.overview, state.basePath, members)}
    ${renderDecisionBanners(visible, props, members)} ${renderBlockerBoard(state, visible)}
    ${props.slotsNotice
      ? html`<p class="my-work__notice-line" role="status">${props.slotsNotice}</p>`
      : nothing}
    ${props.slotsError
      ? html`<p class="my-work__error-line" role="alert">${props.slotsError}</p>`
      : nothing}
    <!-- Filters are for administrators; everyone else gets the search box above. Counted over what
         the list below draws, so the numbers and the rows agree. -->
    ${props.viewerIsAdmin
      ? renderListFilters(mode === "cards" ? [...projects, ...others] : visible, rerender)
      : nothing}
    ${mode === "cards"
      ? renderCards(state, props, projects, others, tucked.length)
      : renderListMode(state, props, visible, mode)}
    <!-- Says how many are held back and offers them straight back. A list that silently drops
         rows is indistinguishable from one that lost them. -->
    ${tucked.length
      ? html`<p class="my-work__hidden-line" data-testid="my-work-hidden-line">
          ${t("myWork.hidden.count", { count: String(tucked.length) })}
          <button
            type="button"
            class="btn btn--sm"
            data-testid="my-work-show-hidden"
            @click=${() => {
              clearHiddenPapers(props.memberId);
              rerender();
            }}
          >
            ${t("myWork.hidden.showAll")}
          </button>
        </p>`
      : nothing}
  </section>`;
}
