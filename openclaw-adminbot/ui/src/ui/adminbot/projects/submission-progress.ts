import { html, nothing } from "lit";
import {
  adminBotPaperSlotRegistry,
  type AdminBotPaperSlot,
} from "../../../../../extensions/adminbot/src/contracts/paper-slots.js";
import type { PaperSlotOverviewRow } from "../api/paper-admin.ts";
import type { PaperCycle } from "../api/papers.ts";
import type { AdminBotPaperRecord } from "../controllers/admin.ts";
import { isPaperCompleted } from "../paper-completion.ts";
import {
  PROJECT_LANES,
  projectPath,
  navigateToProject,
  type ProjectSummary,
  type ProjectTab,
} from "./model.ts";
import type { ProjectsNavState } from "./nav.ts";

type Task = ProjectSummary["todos"][number] & { field?: string };
function overviewTasks(row?: PaperSlotOverviewRow): Task[] {
  return (row?.missing_slots ?? []).flatMap((id) => {
    if (!Object.hasOwn(adminBotPaperSlotRegistry, id)) return [];
    const definition = adminBotPaperSlotRegistry[id as AdminBotPaperSlot];
    return [{ id, label: definition.label, lane: definition.branch, ready: true }];
  });
}

export function submissionProgress(
  paper: AdminBotPaperRecord,
  summary?: ProjectSummary,
  row?: PaperSlotOverviewRow,
  cycle?: PaperCycle,
) {
  const counts = summary ?? row;
  const total = counts?.required_count ?? 0;
  const done = counts?.provided_count ?? 0;
  const closed =
    isPaperCompleted(paper) ||
    paper.venue_decision === "reject" ||
    row?.closed ||
    row?.cycle_closed ||
    cycle?.cycleClosed ||
    row?.dormant;
  const tasks = closed ? [] : (summary?.todos ?? overviewTasks(row));
  const ready: Task[] = [],
    waiting: Task[] = [],
    review: Task[] = [];
  for (const task of tasks) {
    const platform = task.id === "x_draft" ? "x" : task.id === "linkedin_draft" ? "linkedin" : null;
    const saved =
      platform &&
      cycle?.drafts.some(
        (d) => d.platform === platform && (d.status === "draft" || d.status === "circulated"),
      );
    if (saved) review.push({ ...task, label: platform === "x" ? "X draft" : "LinkedIn draft" });
    else if (task.ready) ready.push(task);
    else waiting.push(task);
  }
  const details =
    !closed && paper.venue_decision === "accept" ? (cycle?.missingAcceptanceDetails ?? []) : [];
  if (details.length) {
    const fields: Record<string, string> = {
      "accepted venue": "accepted-venue",
      year: "accepted-year",
      "archival or not": "archival",
      "presentation type": "presentation",
    };
    ready.push({
      id: "venue_decision",
      lane: "venue",
      field: fields[details[0]!],
      label:
        "Confirm " +
        details
          .map((label) => (label === "archival or not" ? "archival status" : label))
          .join(" and ") +
        " when known",
      ready: true,
    });
  }
  return { total, done, closed, ready, review, waiting };
}
export type SubmissionProgress = ReturnType<typeof submissionProgress>;

function taskLink(state: ProjectsNavState, paperId: string, task: Task, label: string) {
  const tab: ProjectTab =
    PROJECT_LANES.find((lane) => lane.branch === task.lane)?.segment ?? "project";
  return html`<a
    href=${projectPath(paperId, tab, state.basePath)}
    @click=${(event: MouseEvent) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      navigateToProject(state, paperId, tab);
      requestAnimationFrame(() => {
        const id = CSS.escape(paperId);
        const slot = CSS.escape(task.id);
        const drafts =
          task.id === "x_draft" || task.id === "linkedin_draft"
            ? document.getElementById("paper-social-drafts-" + paperId)
            : null;
        if (drafts instanceof HTMLDetailsElement) drafts.open = true;
        const target =
          drafts?.querySelector<HTMLElement>("summary") ??
          (task.field
            ? document.querySelector<HTMLElement>(`[data-testid="paper-${task.field}-${id}"]`)
            : document.querySelector<HTMLElement>(`[data-testid="paper-slot-${id}-${slot}"]`));
        if (!target) return;
        for (let parent = target.parentElement; parent; parent = parent.parentElement) {
          if (parent instanceof HTMLDetailsElement) parent.open = true;
        }
        target.focus({ preventScroll: true });
        target.scrollIntoView?.({ block: "center" });
      });
    }}
    >${label}</a
  >`;
}

export function renderSubmissionProgress(
  state: ProjectsNavState,
  id: string,
  p: SubmissionProgress,
) {
  if (p.closed || !p.total || p.done < 0 || p.done > p.total) return nothing;
  const next = p.ready[0] ?? p.review[0];
  return html`<section
    class="project-progress"
    aria-label="Submission checklist"
    data-testid="submission-progress"
  >
    <div class="project-progress__line">
      <strong>Required checklist</strong>
      <span class="ab-num">${p.done} of ${p.total} provided or waived</span>
    </div>
    <progress
      aria-label="Required items provided or waived"
      value=${p.done}
      max=${p.total}
    ></progress>
    <div class="project-progress__next">
      ${next
        ? html`<span>${p.ready.length ? "Next" : "Review"}</span>${taskLink(
              state,
              id,
              next,
              next.label,
            )}`
        : p.waiting.length || p.done < p.total
          ? "Waiting on other steps"
          : "Required checklist complete"}
      ${p.review.length ? html`<span>${p.review.length} awaiting approval</span>` : nothing}
    </div>
  </section>`;
}

export function renderSubmissionTasks(state: ProjectsNavState, id: string, p: SubmissionProgress) {
  const list = (tasks: Task[], kind: "is-ready" | "is-waiting", status?: string) =>
    html`<ul class="project__todos">
      ${tasks.map(
        (t) => html`<li class=${kind}>
          ${taskLink(state, id, t, t.label)}
          <small>${status ?? PROJECT_LANES.find((l) => l.branch === t.lane)?.label}</small>
        </li>`,
      )}
    </ul>`;
  return html`${p.ready.length
    ? list(p.ready, "is-ready")
    : p.review.length
      ? nothing
      : html`<p>Nothing can be done yet.</p>`}
  ${p.review.length
    ? html`<strong>Saved drafts</strong>${list(p.review, "is-ready", "Awaiting approval")}`
    : nothing}
  ${p.waiting.length
    ? html`<details class="project__fold project-progress__waiting" data-testid="project-waiting">
        <summary>${p.waiting.length} more, waiting on earlier steps</summary>
        ${list(p.waiting, "is-waiting")}
      </details>`
    : nothing}`;
}
