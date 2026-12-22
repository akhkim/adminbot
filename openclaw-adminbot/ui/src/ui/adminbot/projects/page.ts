// One project's page at /my-work/<paper>/<tab>: a Project tab for the record itself, and a tab per
// lane holding that lane's checklist.
//
// Reads the paper from the lab list the page already holds and its checklist from the per-paper
// cycle read. Every write goes through the workspace props (surfaces/projects.ts), so the service's
// own checks -- who may fill which slot, what shape a link must have -- are the ones that apply.
//
// The Project tab carries what the old card did around the checklist: the decision banner, the
// blockers, where the paper is aimed and whether it is finished, its details and people, the
// timeline and next steps, the weekly log, its history, and delete. The lane tabs carry the
// checklist itself, drawn by the same renderer the flat view uses, one branch per tab, with the
// venue decision on Venue and the drafts and conference rows on Social.
import { html, nothing, type TemplateResult } from "lit";
import { labProjectLinks } from "../../../../../extensions/adminbot/src/workflows/papers/lab-projects.js";
import { summarizeProject } from "../../../../../extensions/adminbot/src/workflows/papers/my-projects.js";
import { renderSkeleton } from "../../loading/skeleton.ts";
import { loadStoredMemberSession, resolveAdminBotBaseUrl } from "../auth/session.ts";
import type { AdminBotPaperRecord } from "../controllers/admin.ts";
import { isPaperCompleted } from "../paper-completion.ts";
import { openPreRegistrationDialog } from "../pre-registration.ts";
import { historyToggle } from "../views/history-toggle.ts";
import { renderPaperDetails, renderPaperSlots } from "../views/paper-slots.ts";
import { renderPaperTimeline } from "../views/paper-timeline.ts";
import {
  renderBlockerForm,
  renderPaperBlockers,
  renderReportBlockerButton,
} from "./blocker-report.ts";
import { openOpenReviewTweet, renderCycle, renderWeeklyUpdates } from "./cycle.ts";
import { renderDecisionBanners } from "./decisions.ts";
import { renderProjectDetails } from "./details.ts";
import {
  navigateToProject,
  ownPapers,
  PROJECT_LANES,
  projectPath,
  type ProjectLane,
  type ProjectSummary,
  type ProjectTab,
} from "./model.ts";
import type { ProjectsNavState } from "./nav.ts";
import { renderDeletePaper, renderHideButton, renderPaperRecentEdits } from "./paper-actions.ts";
import {
  renderAcceptance,
  renderCompletion,
  renderNextStep,
  renderOutstanding,
  renderStepControls,
} from "./progress.ts";
import { missingOf, outcomeOf, PAPER_LINK_LABEL, venueLabelOf } from "./project-facets.ts";
import { renderOutcome, renderStepBar } from "./project-row.ts";
import { renderTarget, renderVenueTargets } from "./venues.ts";
import type { PaperWorkspaceProps } from "./workspace.ts";

type PageState = ProjectsNavState;

/** Papers whose checklist this page has asked for, so a failed read is not retried every render. */
const requested = new Set<string>();

/** Forgets which checklists were asked for, so the next member's pages read their own. */
export function resetProjectPageState(): void {
  requested.clear();
}

function requestCycle(props: PaperWorkspaceProps, paperId: string): void {
  if (props.slots[paperId] || requested.has(paperId) || !props.onLoadSlots) {
    return;
  }
  requested.add(paperId);
  // Out of the render pass: a read that settles synchronously in a test would re-enter Lit.
  queueMicrotask(() => props.onLoadSlots?.(paperId));
}

export function renderProjectPage(
  state: PageState,
  props: PaperWorkspaceProps,
  paperId: string,
  tab: ProjectTab,
) {
  const paper = state.adminBotData?.papers?.find((candidate) => candidate.id === paperId);
  if (!paper) {
    return html`<p class="projects__empty">
      ${state.adminBotLoading ? "Loading…" : "This paper is not on your list."}
      <a href="#" @click=${(event: Event) => back(event, state)}>Back to your projects</a>
    </p>`;
  }
  requestCycle(props, paperId);
  const cycle = props.slots[paper.id];
  // The sidebar's summary covers the viewer's active papers. Any other paper -- finished, or
  // somebody else's -- gets the same summary from the checklist this page has just read.
  const summary =
    state.myProjects?.find((project) => project.paper_id === paperId) ??
    (cycle ? summarizeProject(...serviceShapes(paper, cycle)) : undefined);
  const lane = PROJECT_LANES.find((candidate) => candidate.segment === tab);
  const own = ownPapers(state).some((candidate) => candidate.id === paper.id);
  // An administrator reading somebody else's paper came from All Projects, so that is where back is.
  const toLab = !own && props.viewerIsAdmin;
  return html`<section class="project" data-testid=${`project-${paperId}`}>
    <a
      class="project__back"
      href="#"
      data-testid="project-back"
      @click=${(event: Event) => {
        if (toLab) {
          event.preventDefault();
          state.setTab("adminbotLabProjects");
        } else {
          back(event, state);
        }
      }}
      >‹ ${toLab ? "All projects" : "My projects"}</a
    >
    ${renderHead(state, props, paper, own)} ${renderPaperBlockers(state, props, paper)}
    ${renderBlockerForm(state, props, paper)}
    <nav class="project__tabs" role="tablist">
      ${renderTabLink(state, paperId, "project", "Project", tab, undefined)}
      ${PROJECT_LANES.map((candidate) =>
        renderTabLink(state, paperId, candidate.segment, candidate.label, tab, summary, candidate),
      )}
    </nav>
    ${props.slotsError
      ? html`<p class="project__error my-work__error-line" role="alert">
          ${props.slotsError}
          ${!cycle && props.onLoadSlots
            ? html`<button
                type="button"
                class="btn btn--sm"
                data-testid="project-retry"
                @click=${() => props.onLoadSlots?.(paper.id)}
              >
                Retry
              </button>`
            : nothing}
        </p>`
      : nothing}
    <div class="project__body">
      ${lane
        ? renderLaneTab(state, props, paper, lane)
        : renderProjectTab(state, props, paper, summary, own)}
    </div>
  </section>`;
}

const deadlineFormat = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

type SummaryArgs = Parameters<typeof summarizeProject>;
type ServiceSlots = Parameters<typeof labProjectLinks>[1];

/** The controllers type the service's enums as plain strings; the values are the service's own. */
function serviceShapes(
  paper: AdminBotPaperRecord,
  cycle: PaperWorkspaceProps["slots"][string],
): [SummaryArgs[0], SummaryArgs[1], SummaryArgs[2]] {
  return [paper, cycle.slots, cycle.drafts] as unknown as [
    SummaryArgs[0],
    SummaryArgs[1],
    SummaryArgs[2],
  ];
}

/** Which paper this is, how it stands, where its files are and what has not been filed. */
function renderHead(
  state: PageState,
  props: PaperWorkspaceProps,
  paper: AdminBotPaperRecord,
  own: boolean,
) {
  const slots = props.slots[paper.id]?.slots;
  const links = labProjectLinks(paper, (slots ?? []) as ServiceSlots);
  // Until the checklist is read, "missing" would only mean "not loaded".
  const missing = slots ? missingOf({ ...paper, links }) : [];
  const venue = venueLabelOf(paper);
  const due = Date.parse(paper.deadline ?? "");
  const outcome = outcomeOf(paper);
  const link = (label: string, target: { url: string } | null) =>
    target
      ? html`<a href=${target.url} target="_blank" rel="noopener noreferrer">${label}</a>`
      : nothing;
  return html`<header class="project__head">
    <h2>
      ${paper.title}
      ${paper.alias ? html`<span class="project__alias">#${paper.alias}</span>` : nothing}
    </h2>
    <p class="project__meta">${(paper.authors ?? []).join(", ")}</p>
    <div class="project__facts">
      ${renderOutcome(paper)}
      ${isPaperCompleted(paper)
        ? html`<span class="my-work-item__badge" data-testid=${`my-work-done-badge-${paper.id}`}
            >Completed</span
          >`
        : nothing}
      <span class="project-venue ${venue ? "" : "is-empty"}">${venue || "No conference"}</span>
      ${renderStepBar(paper.current_step)}
      ${Number.isFinite(due) && (outcome === "writing" || outcome === "review")
        ? html`<span class="project__due"
            >${outcome === "writing" ? "Due" : "Deadline"}
            <span class="ab-num" data-testid="project-deadline"
              >${deadlineFormat.format(due)}</span
            ></span
          >`
        : nothing}
    </div>
    <div class="project__links" data-testid="project-links">
      ${links.primary ? link(PAPER_LINK_LABEL[links.primary.kind], links.primary) : nothing}
      ${links.primary?.kind === "github" ? nothing : link("Code", links.github)}
      ${link("Slides", links.slides)} ${link("Poster", links.poster)}
      ${missing.length
        ? html`<span class="project-missing" data-testid="project-missing"
            >No ${missing.join(", ")} yet</span
          >`
        : nothing}
      <span class="project__actions">
        ${renderReportBlockerButton(state, props, paper)}
        ${own ? renderHideButton(props, paper) : nothing}
      </span>
    </div>
  </header>`;
}

function back(event: Event, state: PageState) {
  event.preventDefault();
  navigateToProject(state, null);
}

function renderTabLink(
  state: PageState,
  paperId: string,
  segment: ProjectTab,
  label: string,
  current: ProjectTab,
  summary: ProjectSummary | undefined,
  lane?: ProjectLane,
) {
  const open = lane && summary ? summary.lanes[lane.branch].open : 0;
  return html`<a
    role="tab"
    aria-selected=${segment === current ? "true" : "false"}
    class="project__tab ${segment === current ? "is-active" : ""}"
    href=${`${state.basePath}/my-work/${encodeURIComponent(paperId)}${segment === "project" ? "" : `/${segment}`}`}
    data-testid=${`project-tab-${segment}`}
    @click=${(event: MouseEvent) => {
      event.preventDefault();
      navigateToProject(state, paperId, segment);
    }}
    >${lane
      ? html`<span class="lane-dot lane-dot--${lane.branch}" aria-hidden="true"></span>`
      : nothing}${label}${open ? html`<small>${open}</small>` : nothing}</a
  >`;
}

// ---------------------------------------------------------------- Project tab

function renderOpenWork(
  state: PageState,
  props: PaperWorkspaceProps,
  paper: AdminBotPaperRecord,
  summary: ProjectSummary | undefined,
) {
  // Talk items for a conference already held: obsolete, so out of the list, one press away.
  const obsolete = historyToggle({
    testId: "project-obsolete-todos",
    label: `Conference over (${summary?.obsolete_todos?.length ?? 0})`,
    items: (summary?.obsolete_todos ?? []).map(
      (todo) => html`<span data-testid="project-obsolete-todo">${todo.label}</span>`,
    ),
  });
  return html`${renderOpenTodos(state, props, paper, summary)}${obsolete}`;
}

function renderOpenTodos(
  state: PageState,
  props: PaperWorkspaceProps,
  paper: AdminBotPaperRecord,
  summary: ProjectSummary | undefined,
) {
  const row = props.overview.find((candidate) => candidate.paper_id === paper.id);
  const settled = Boolean(paper.artifacts?.completed_at) || paper.venue_decision === "reject";
  if (summary?.todos.length && !settled && !row?.closed && !row?.dormant) {
    const ready = summary.todos.filter((todo) => todo.ready);
    const waiting = summary.todos.filter((todo) => !todo.ready);
    const list = (todos: ProjectSummary["todos"]) =>
      html`<ul class="project__todos">
        ${todos.map((todo) => {
          const lane = PROJECT_LANES.find((candidate) => candidate.branch === todo.lane);
          const segment = lane?.segment ?? "project";
          return html`<li class=${todo.ready ? "is-ready" : "is-waiting"}>
            <a
              href=${projectPath(paper.id, segment, state.basePath)}
              @click=${(event: Event) => {
                event.preventDefault();
                navigateToProject(state, paper.id, segment);
              }}
              >${todo.label}</a
            >
            <small>${lane?.label ?? ""}</small>
          </li>`;
        })}
      </ul>`;
    return html`${ready.length ? list(ready) : html`<p>Nothing can be done yet.</p>`}
    ${waiting.length
      ? html`<details class="project__fold" data-testid="project-waiting">
          <summary>${waiting.length} more, waiting on earlier steps</summary>
          ${list(waiting)}
        </details>`
      : nothing}`;
  }
  // Finished, rejected or dormant: nobody is chased for the rest, so say how it stands instead.
  return row
    ? html`<p>${renderOutstanding(row, Boolean(paper.artifacts?.completed_at))}</p>`
    : html`<p>Nothing open.</p>`;
}

function renderProjectTab(
  state: PageState,
  props: PaperWorkspaceProps,
  paper: AdminBotPaperRecord,
  summary: ProjectSummary | undefined,
  own: boolean,
) {
  const cycle = props.slots[paper.id];
  return html`
    ${own ? renderDecisionBanners([paper], props, state.adminBotData?.members ?? []) : nothing}
    <div class="project__grid">
      <section class="project__panel">
        <h3>To do now</h3>
        ${renderOpenWork(state, props, paper, summary)}
        <details class="project__fold">
          <summary>Who does what next</summary>
          ${renderNextStep(paper)}
        </details>
      </section>
      <div class="project__side">
        <section class="project__panel">
          <h3>Step</h3>
          ${renderStepControls(paper, props)}
        </section>
        <section class="project__panel" data-testid="project-target">
          <h3>Conference</h3>
          ${paper.venue_decision === "accept" || isPaperCompleted(paper)
            ? renderCompletion(paper, props)
            : html`${renderVenueTargets(paper)} ${renderTarget(paper, props)}
                <div>
                  <button
                    type="button"
                    class="btn btn--sm"
                    data-testid="project-prereg"
                    @click=${() =>
                      openPreRegistrationDialog({
                        papers: [paper],
                        onSavePaper: props.onSavePaper,
                        onDone: () => props.onRerender?.(),
                      })}
                  >
                    Pre-register venues
                  </button>
                </div>`}
        </section>
      </div>
      ${renderPaperTimeline({ paperId: paper.id, slots: cycle?.slots ?? [], paper })}
    </div>
    ${renderProjectDetails(state, props, paper)}
    <section data-testid="project-people">
      ${renderPaperDetails({
        paperId: paper.id,
        details: {
          authors: paper.authors ?? [],
          // The picker renders when the roster is on hand; without it the block falls back to the
          // old text box rather than an author list nobody can add to.
          authorLinks: paper.author_links ?? [],
          members: (state.adminBotData?.members ?? []).map((member) =>
            member.email
              ? { id: member.id, name: member.name, hint: member.email }
              : { id: member.id, name: member.name },
          ),
          coauthorDraft: state.myWorkCoauthorDraft?.[paper.id] ?? {
            email: "",
            name: "",
            twitter: "",
          },
          onCoauthorDraftChange: (draft) => {
            const current = state.myWorkCoauthorDraft?.[paper.id] ?? {
              email: "",
              name: "",
              twitter: "",
            };
            state.myWorkCoauthorDraft = {
              ...state.myWorkCoauthorDraft,
              [paper.id]: { ...current, ...draft },
            };
            props.onRerender?.();
          },
          feedbackGivers: paper.feedback_givers ?? [],
          venue: paper.venue ?? paper.artifacts?.conference ?? "",
          authorRoles: paper.author_roles ?? "",
          // The same paper save every other control here uses, so the people and the step pointer
          // cannot end up on different records.
          onSaveDetails: (details) =>
            props.onSavePaper({
              id: paper.id,
              title: paper.title,
              authors: details.authors,
              // The links are the author list now; `authors` rides along for an older service.
              ...(details.authorLinks ? { authorLinks: details.authorLinks } : {}),
              feedbackGivers: details.feedbackGivers,
              venue: details.venue,
              authorRoles: details.authorRoles,
              currentStep: paper.current_step,
            }),
        },
      })}
    </section>
    ${cycle ? renderWeeklyUpdates(paper, props) : nothing}
    <!-- Who moved this paper, and when, then the one destructive control: last, so it is not
         something to hit while scrolling. -->
    ${renderPaperRecentEdits(state, props, paper)} ${renderDeletePaper(paper, props)}
  `;
}

// ---------------------------------------------------------------- lane tabs

/**
 * Below the Talk checklist, whose Poster rows it answers: does this poster go in the lab's print
 * run. The element asks the service and draws nothing for a paper that owes no poster, so it is
 * mounted on every Talk tab and the module loads with the first one.
 */
function renderPosterPrint(state: PageState, paper: AdminBotPaperRecord) {
  const session = loadStoredMemberSession();
  if (!session) {
    return nothing;
  }
  void import("../views/poster-print.ts");
  return html`<adminbot-poster-print-request
    .baseUrl=${resolveAdminBotBaseUrl(state.settings)}
    .sessionToken=${session.sessionToken}
    .paperId=${paper.id}
  ></adminbot-poster-print-request>`;
}

function renderLaneTab(
  state: PageState,
  props: PaperWorkspaceProps,
  paper: AdminBotPaperRecord,
  lane: ProjectLane,
) {
  const cycle = props.slots[paper.id];
  const extra: TemplateResult | typeof nothing =
    lane.branch === "venue"
      ? html`<section class="project__panel">
          <h3>Venue decision</h3>
          ${renderAcceptance(paper, props)}
        </section>`
      : lane.branch === "social"
        ? renderCycle(state, paper, props)
        : lane.branch === "talk"
          ? renderPosterPrint(state, paper)
          : nothing;
  return html`${cycle
    ? renderPaperSlots({
        paperId: paper.id,
        paperTitle: paper.title,
        paper,
        slots: cycle.slots,
        stages: cycle.stages,
        loading: props.slotsBusyId === paper.id,
        onSaveSlot: (slot, input) => props.onSaveSlot(paper.id, slot, input),
        branch: lane.branch,
        ...(cycle.talkMaterials ? { talkMaterials: cycle.talkMaterials } : {}),
        // "Write the draft" on a social gate opens the drafts below it on the same tab.
        ...(lane.branch === "social"
          ? {
              onOpenDraft: () => {
                const el = document.getElementById(`paper-social-drafts-${paper.id}`);
                if (el instanceof HTMLDetailsElement) {
                  el.open = true;
                  el.scrollIntoView({ behavior: "smooth", block: "start" });
                }
              },
              ...(props.viewerIsAdmin
                ? { onOpenOpenReviewTweet: () => openOpenReviewTweet(paper.id) }
                : {}),
            }
          : {}),
      })
    : renderSkeleton({
        count: 5,
        label: "Loading this paper's checklist…",
        testId: "project-checklist-loading",
      })}
  ${extra}`;
}
