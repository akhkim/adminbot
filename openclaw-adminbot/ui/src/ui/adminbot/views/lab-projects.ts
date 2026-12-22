// Lab Projects: every project in the lab, one row each, for the admins.
//
// My Projects is one person's plate; this is the lab's. It reads GET /lab/projects, which the
// service refuses to anyone but an admin, so the tab being admin-only (access.ts) is only the
// courtesy of not offering a page that would answer 403. A row opens the same project page My
// Projects draws -- this view has no detail of its own to drift from it.
import { html, LitElement, nothing, type PropertyValues } from "lit";
import { property, state } from "lit/decorators.js";
import type {
  AdminBotLabProject,
  AdminBotLabProjectStatus,
} from "../../../../../extensions/adminbot/src/workflows/papers/lab-projects.js";
import { renderSkeleton } from "../../loading/skeleton.ts";
import { authedJson, peekAuthedRead } from "../auth/session.ts";
import {
  hasProjectFilters,
  matchesProjectFilters,
  missingOf,
  PAPER_LINK_LABEL,
  venueLabelOf,
  type ProjectFilters,
} from "../projects/project-facets.ts";
import { renderProjectFacts, renderProjectFilterBar } from "../projects/project-row.ts";

export type LabProject = AdminBotLabProject;

const STATUS_LABEL: Record<AdminBotLabProjectStatus, string> = {
  active: "Active",
  dormant: "Dormant",
  completed: "Completed",
  rejected: "Rejected",
};

// Active projects are the list; the rest sink into one closed fold each, in this order.
const SETTLED: readonly AdminBotLabProjectStatus[] = ["dormant", "completed", "rejected"];

/** Rows drawn per group before "Show more", so a long lab stays a short page. */
export const LAB_PROJECTS_PAGE = 20;

/** Whether a project matches the search box: title, alias, any member or author, conference, topic or tag. */
export function labProjectMatches(project: LabProject, query: string): boolean {
  const needles = query.toLocaleLowerCase().split(/\s+/u).filter(Boolean);
  if (needles.length === 0) {
    return true;
  }
  const haystack = [
    project.title,
    project.alias ?? "",
    project.topic ?? "",
    project.venue ?? "",
    venueLabelOf(project),
    ...project.tags,
    ...project.members.map((member) => member.name),
    ...project.authors,
  ]
    .join("\n")
    .toLocaleLowerCase();
  return needles.every((needle) => haystack.includes(needle));
}

/** "22 Dec", with the year only when it is not this one. */
function shortDay(iso: string | undefined, now = new Date()): string {
  const at = iso ? new Date(iso) : undefined;
  if (!at || Number.isNaN(at.getTime())) {
    return "";
  }
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
    ...(at.getUTCFullYear() === now.getUTCFullYear() ? {} : { year: "numeric" }),
  }).format(at);
}

/** Everyone on the project: linked members first, else the paper's author list. */
function people(project: LabProject): string[] {
  return project.members.length ? project.members.map((member) => member.name) : project.authors;
}

/** The row's one-line people summary: the first name and how many more. */
function peopleShort(project: LabProject): string {
  const names = people(project);
  if (names.length === 0) {
    return "No members linked";
  }
  return names.length === 1 ? names[0] : `${names[0]} +${names.length - 1}`;
}

export class LabProjectsView extends LitElement {
  @property() baseUrl = "";
  @property() sessionToken = "";
  @property({ attribute: false }) onOpen: (paperId: string) => void = () => {};
  @state() private projects: LabProject[] | null = null;
  @state() private query = "";
  @state() private filters: ProjectFilters = {};
  @state() private loading = false;
  @state() private error = "";
  // How many rows each group draws; a group not named here draws LAB_PROJECTS_PAGE.
  @state() private limits: Partial<Record<AdminBotLabProjectStatus, number>> = {};
  // Counts loads so an answer that arrives after a newer one was asked for is dropped.
  private request = 0;

  // Light DOM, so the shared fold and button styles apply; this page's own rules live in
  // styles/lab-projects-list.css under the element's name.
  protected override createRenderRoot() {
    return this;
  }

  protected override willUpdate(changed: PropertyValues) {
    if (changed.has("sessionToken") || changed.has("baseUrl")) {
      // A list read for one session is never left on screen under another.
      this.projects = null;
      void this.load();
    }
  }

  // No Refresh button: the list reloads quietly when the tab comes back into view.
  private readonly onVisible = () => {
    if (document.visibilityState === "visible" && this.sessionToken && !this.loading) {
      void this.load();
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

  private async load() {
    const request = ++this.request;
    if (!this.sessionToken) {
      this.projects = null;
      this.error = "Sign in as an admin to see the lab's projects.";
      return;
    }
    const baseUrl = this.baseUrl.replace(/\/$/, "");
    // Opened before in this session: the list it showed then is drawn at once, and the request
    // below -- which still goes out -- replaces it or reports why it cannot.
    const seen = peekAuthedRead(baseUrl, "/lab/projects", this.sessionToken) as {
      projects?: LabProject[];
    } | null;
    if (Array.isArray(seen?.projects)) {
      this.projects = seen.projects;
    }
    this.loading = true;
    this.error = "";
    try {
      const result = await authedJson(baseUrl, "/lab/projects", "GET", this.sessionToken);
      if (request !== this.request) {
        return;
      }
      if ("unreachable" in result) {
        // A list already on screen stays: an unreachable service should not also blank it.
        this.error = "The project list could not load: AdminBot could not be reached.";
        return;
      }
      const body = result.body as {
        projects?: LabProject[];
        error?: { message?: string };
      } | null;
      if (!result.response.ok || !body?.projects) {
        this.projects = null;
        this.error =
          result.response.status === 403
            ? "Lab Projects is for admins."
            : (body?.error?.message ??
              `The project list could not load (${result.response.status}).`);
        return;
      }
      this.projects = body.projects;
    } finally {
      if (request === this.request) {
        this.loading = false;
      }
    }
  }

  private open(event: Event, paperId: string) {
    event.preventDefault();
    this.onOpen(paperId);
  }

  private renderSlot(label: string, link: { url: string } | null) {
    return link
      ? html`<a class="slot" href=${link.url} target="_blank" rel="noopener noreferrer"
          >${label}</a
        >`
      : html`<span class="slot empty">${label}: not yet</span>`;
  }

  private renderProject(project: LabProject) {
    const weekly = project.last_weekly_update;
    const primary = project.links.primary;
    const names = people(project);
    const missing = missingOf(project);
    return html`<li
      class="project-row lab-projects__row"
      data-testid=${`lab-project-${project.paper_id}`}
    >
      <div class="project-row__title">
        <button
          type="button"
          class="title"
          title="Open the project page"
          @click=${(event: Event) => this.open(event, project.paper_id)}
        >
          ${project.title}
        </button>
        ${primary
          ? html`<a class="primary" href=${primary.url} target="_blank" rel="noopener noreferrer"
              >${PAPER_LINK_LABEL[primary.kind]}</a
            >`
          : nothing}
      </div>
      ${renderProjectFacts(project)}
      <details class="project-row__sub lab-projects__more">
        <summary>
          <span class="summary-text"
            ><span>${peopleShort(project)}</span>
            ${project.alias ? html`<span class="alias">#${project.alias}</span>` : nothing}
            ${missing.length
              ? html`<span class="project-missing">No ${missing.join(", ")}</span>`
              : nothing}
            <span class="updated">Updated ${shortDay(project.last_update_at)}</span></span
          >
        </summary>
        <div class="lab-projects__detail">
          ${names.length > 1 ? html`<p class="members">${names.join(", ")}</p>` : nothing}
          ${project.topic || project.tags.length
            ? html`<p class="meta">
                ${[project.topic, ...project.tags].filter(Boolean).join(" · ")}
              </p>`
            : nothing}
          ${weekly
            ? html`<p class="meta">
                Weekly update by ${weekly.name ?? weekly.member_id}, week of ${weekly.week_start}
              </p>`
            : nothing}
          <div class="links">
            ${primary
              ? nothing
              : html`<span class="slot empty">No paper, repo or doc linked yet</span>`}
            ${project.links.github && primary?.kind !== "github"
              ? html`<a href=${project.links.github.url} target="_blank" rel="noopener noreferrer"
                  >GitHub repo</a
                >`
              : nothing}
            ${project.links.slack_channel
              ? html`<span class="slack">Slack #${project.links.slack_channel}</span>`
              : nothing}
            ${this.renderSlot("Slides", project.links.slides)}
            ${this.renderSlot("Poster", project.links.poster)}
          </div>
        </div>
      </details>
    </li>`;
  }

  /** One group's rows, the first LAB_PROJECTS_PAGE of them, then "Show more". */
  private renderRows(status: AdminBotLabProjectStatus, rows: LabProject[]) {
    const limit = this.limits[status] ?? LAB_PROJECTS_PAGE;
    const hidden = rows.length - limit;
    return html`<ul class="lab-projects__list" data-testid=${`lab-projects-${status}`}>
        ${rows.slice(0, limit).map((project) => this.renderProject(project))}
      </ul>
      ${hidden > 0
        ? html`<button
            type="button"
            class="btn btn--sm lab-projects__show-more"
            data-testid=${`lab-projects-more-${status}`}
            @click=${() => (this.limits = { ...this.limits, [status]: limit + LAB_PROJECTS_PAGE })}
          >
            Show ${Math.min(hidden, LAB_PROJECTS_PAGE)} more
          </button>`
        : nothing}`;
  }

  private renderList(all: LabProject[]) {
    const searching = this.query.trim() !== "" || hasProjectFilters(this.filters);
    const shown = all.filter(
      (project) =>
        labProjectMatches(project, this.query) && matchesProjectFilters(project, this.filters),
    );
    const of = (status: AdminBotLabProjectStatus) =>
      shown.filter((project) => project.status === status);
    const active = of("active");
    return html`${searching
      ? html`<p class="hint" data-testid="lab-projects-count">
          ${shown.length} of ${all.length} projects
        </p>`
      : nothing}
    ${shown.length === 0
      ? html`<p class="hint" data-testid="lab-projects-empty">
          ${searching ? "No project matches." : "No projects yet."}
        </p>`
      : nothing}
    ${active.length ? this.renderRows("active", active) : nothing}
    ${SETTLED.map((status) => {
      const rows = of(status);
      // A search opens the folds it found something in; a fold the viewer opened stays open.
      return rows.length
        ? html`<details
            class="adminbot-fold lab-projects__fold"
            data-testid=${`lab-projects-fold-${status}`}
            ?open=${searching}
          >
            <summary>${STATUS_LABEL[status]} (${rows.length})</summary>
            ${this.renderRows(status, rows)}
          </details>`
        : nothing;
    })}`;
  }

  override render() {
    return html`<section class="lab-projects">
      ${renderProjectFilterBar({
        projects: this.projects ?? [],
        filters: this.filters,
        query: this.query,
        searchLabel: "Search projects",
        placeholder: "Search title, person, conference",
        onQuery: (query) => (this.query = query),
        onFilters: (filters) => (this.filters = filters),
      })}
      ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
      ${this.projects
        ? this.renderList(this.projects)
        : this.loading
          ? renderSkeleton({
              count: 6,
              label: "Loading the lab's projects…",
              testId: "lab-projects-loading",
            })
          : nothing}
    </section>`;
  }
}

if (!customElements.get("adminbot-lab-projects")) {
  customElements.define("adminbot-lab-projects", LabProjectsView);
}

export function renderLabProjects(
  baseUrl: string,
  sessionToken: string,
  onOpen: (paperId: string) => void,
) {
  return html`<adminbot-lab-projects
    .baseUrl=${baseUrl}
    .sessionToken=${sessionToken}
    .onOpen=${onOpen}
  ></adminbot-lab-projects>`;
}
