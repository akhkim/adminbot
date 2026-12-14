// The "Run now" view of the Tasks & Tools page: jobs that exist to be pressed, not scheduled.
// Each tool is one row: its name, the first clause of its description, and Run. The rest of the
// description waits behind a closed "More" fold.
//
// Its own file because ui/src/ui/views/cron.ts is already close to the 2,200-line `max-lines`
// threshold that ADR-0006 grandfathers the existing offenders against; a new section belongs
// outside it rather than pushing it over.
//
// Strings here are literal English rather than `t(...)` keys. Every AdminBot surface in this repo
// is written that way, and the shipped locale bundles already sit 442 keys behind English
// (docs/refactor-baseline.md) — adding keys only English defines would widen that gap.

import { html, nothing } from "lit";
import { t } from "../../i18n/index.ts";
import { formatRelativeTimestamp } from "../format.ts";

export type CronCommandJobStatus = "idle" | "running" | "ok" | "error";

export type CronCommandJob = {
  id: string;
  name: string;
  description: string;
  status: CronCommandJobStatus;
  // What the last press produced, in one line — "wrote 12 updates across 4 days", or the reason it
  // failed. Absent until the job has been run in this session.
  detail?: string;
  // Where the job's output landed, when it lands somewhere a person can open.
  resultUrl?: string;
  resultLabel?: string;
  finishedAtMs?: number;
  // Why the button is disabled, or absent when it is not. A reason rather than a boolean so the
  // UI can say what is missing instead of showing a dead control.
  disabledReason?: string;
};

export function renderCronCommandJobs(params: {
  jobs: CronCommandJob[];
  onRun: (id: string) => void;
}) {
  if (!params.jobs.length) {
    return nothing;
  }
  return html`
    <section class="cron-command-jobs" data-testid="cron-run-now">
      ${params.jobs.map((job) => renderCommandJob(job, params.onRun))}
    </section>
  `;
}

/**
 * The first clause of a tool's description, and whatever follows it. The first clause is the one
 * line a person reads to pick the tool; the rest waits behind "More".
 */
export function splitCommandJobDescription(description: string): { lead: string; rest: string } {
  const text = description.trim();
  const match = /^(.+?)(?:[.:;](?:\s+|$)|\s+[\u2014\u2013-]\s+)/u.exec(text);
  if (!match) {
    return { lead: text, rest: "" };
  }
  const lead = match[1].trim();
  const remainder = text.slice(match[0].length).trim();
  const rest = remainder ? remainder.charAt(0).toUpperCase() + remainder.slice(1) : "";
  return { lead: text.charAt(match[1].length) === "." ? `${lead}.` : lead, rest };
}

function renderCommandJob(job: CronCommandJob, onRun: (id: string) => void) {
  const running = job.status === "running";
  const { lead, rest } = splitCommandJobDescription(job.description);
  return html`
    <div class="cron-command-job" data-test-id=${`cron-command-job-${job.id}`}>
      <div class="cron-command-job__text">
        <div class="cron-command-job__name">${job.name}</div>
        <div class="cron-command-job__desc muted">${lead}</div>
        ${renderOutcome(job)}
        ${rest
          ? html`<details class="adminbot-fold cron-command-job__more">
              <summary>${t("cron.jobList.more")}</summary>
              <p class="cron-command-job__rest muted">${rest}</p>
            </details>`
          : nothing}
      </div>
      <div class="cron-command-job__actions">
        <button
          class="btn btn--sm"
          type="button"
          ?disabled=${running || Boolean(job.disabledReason)}
          title=${job.disabledReason ?? ""}
          @click=${() => onRun(job.id)}
        >
          ${running ? "Running…" : "Run"}
        </button>
      </div>
    </div>
  `;
}

function renderOutcome(job: CronCommandJob) {
  if (job.disabledReason) {
    return html`<div class="cron-command-job__outcome muted">${job.disabledReason}</div>`;
  }
  if (job.status === "running") {
    return html`<div class="cron-command-job__outcome muted">
      Running — this can take a few minutes.
    </div>`;
  }
  if (job.status === "idle" || !job.detail) {
    return nothing;
  }
  const when =
    job.finishedAtMs === undefined
      ? nothing
      : html` <span class="muted">· ${formatRelativeTimestamp(job.finishedAtMs)}</span>`;
  return html`
    <div
      class=${`cron-command-job__outcome ${job.status === "error" ? "cron-command-job__outcome--error" : ""}`}
    >
      <span class=${job.status === "error" ? "chip chip-danger" : "chip chip-ok"}>
        ${job.status === "error" ? "Failed" : "Done"}
      </span>
      <span>${job.detail}</span>${when}
      ${job.resultUrl
        ? html` <a href=${job.resultUrl} target="_blank" rel="noreferrer noopener"
            >${job.resultLabel ?? "Open"}</a
          >`
        : nothing}
    </div>
  `;
}
