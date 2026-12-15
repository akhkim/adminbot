// Control UI view renders cron screen content.
import { html, nothing } from "lit";
import { ifDefined } from "lit/directives/if-defined.js";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import { t } from "../../i18n/index.ts";
import { onViewSessionReset } from "../adminbot/view-session-reset.ts";
import {
  renderPageViews,
  viewFromHash,
  writeViewHash,
  type PageView,
} from "../adminbot/views/page-views.ts";
import type {
  CronFieldErrors,
  CronFieldKey,
  CronJobsLastStatusFilter,
  CronJobsScheduleKindFilter,
} from "../controllers/cron.ts";
import { getCronJobPayload } from "../cron-payload.ts";
import { resolveCronJobLastRunStatus } from "../cron-status.ts";
import { formatRelativeTimestamp, formatMs } from "../format.ts";
import { toSanitizedMarkdownHtml } from "../markdown.ts";
import { pathForTab } from "../navigation.ts";
import { formatCronSchedule, formatNextRun } from "../presenter.ts";
import { normalizeStringEntries, uniqueStrings } from "../string-coerce.ts";
import type { ChannelUiMetaEntry, CronJob, CronRunLogEntry, CronStatus } from "../types.ts";
import type {
  CronDeliveryStatus,
  CronJobsEnabledFilter,
  CronRunScope,
  CronRunsStatusValue,
  CronJobsSortBy,
  CronRunsStatusFilter,
  CronSortDir,
} from "../types.ts";
import type { CronFormState } from "../ui-types.ts";
import { renderCronCommandJobs, type CronCommandJob } from "./cron-command-jobs.ts";

export type CronProps = {
  basePath: string;
  // Jobs the operator triggers by hand, rendered above the scheduled ones. Optional so a caller
  // that has none (tests, embeddings of this view without an AdminBot service) simply omits the
  // section rather than passing an empty array it has to construct.
  commandJobs?: CronCommandJob[];
  onRunCommandJob?: (id: string) => void;
  loading: boolean;
  jobsLoadingMore: boolean;
  status: CronStatus | null;
  jobs: CronJob[];
  jobsTotal: number;
  jobsHasMore: boolean;
  jobsQuery: string;
  jobsEnabledFilter: CronJobsEnabledFilter;
  jobsScheduleKindFilter: CronJobsScheduleKindFilter;
  jobsLastStatusFilter: CronJobsLastStatusFilter;
  jobsSortBy: CronJobsSortBy;
  jobsSortDir: CronSortDir;
  error: string | null;
  busy: boolean;
  form: CronFormState;
  fieldErrors: CronFieldErrors;
  canSubmit: boolean;
  editingJobId: string | null;
  cronFormCollapsed?: boolean;
  channels: string[];
  channelLabels?: Record<string, string>;
  channelMeta?: ChannelUiMetaEntry[];
  runsJobId: string | null;
  runs: CronRunLogEntry[];
  runsTotal: number;
  runsHasMore: boolean;
  runsLoadingMore: boolean;
  runsScope: CronRunScope;
  runsStatuses: CronRunsStatusValue[];
  runsDeliveryStatuses: CronDeliveryStatus[];
  runsStatusFilter: CronRunsStatusFilter;
  runsQuery: string;
  runsSortDir: CronSortDir;
  agentSuggestions: string[];
  modelSuggestions: string[];
  thinkingSuggestions: string[];
  timezoneSuggestions: string[];
  deliveryToSuggestions: string[];
  accountSuggestions: string[];
  onFormChange: (patch: Partial<CronFormState>) => void;
  onRefresh: () => void;
  onAdd: () => void;
  onEdit: (job: CronJob) => void;
  onClone: (job: CronJob) => void;
  onCancelEdit: () => void;
  onToggleFormCollapsed?: (collapsed: boolean) => void;
  onToggle: (job: CronJob, enabled: boolean) => void;
  onRun: (job: CronJob, mode?: "force" | "due") => void;
  onRemove: (job: CronJob) => void;
  /** Open the simplified creation wizard. */
  onQuickCreate?: () => void;
  onLoadRuns: (jobId: string) => void;
  onLoadMoreJobs: () => void;
  onJobsFiltersChange: (patch: {
    cronJobsQuery?: string;
    cronJobsEnabledFilter?: CronJobsEnabledFilter;
    cronJobsScheduleKindFilter?: CronJobsScheduleKindFilter;
    cronJobsLastStatusFilter?: CronJobsLastStatusFilter;
    cronJobsSortBy?: CronJobsSortBy;
    cronJobsSortDir?: CronSortDir;
  }) => void | Promise<void>;
  onJobsFiltersReset: () => void | Promise<void>;
  onLoadMoreRuns: () => void;
  onRunsFiltersChange: (patch: {
    cronRunsScope?: CronRunScope;
    cronRunsStatuses?: CronRunsStatusValue[];
    cronRunsDeliveryStatuses?: CronDeliveryStatus[];
    cronRunsStatusFilter?: CronRunsStatusFilter;
    cronRunsQuery?: string;
    cronRunsSortDir?: CronSortDir;
  }) => void | Promise<void>;
  onNavigateToChat?: (sessionKey: string) => void;
};

function getRunStatusOptions(): Array<{ value: CronRunsStatusValue; label: string }> {
  return [
    { value: "ok", label: t("cron.runs.runStatusOk") },
    { value: "error", label: t("cron.runs.runStatusError") },
    { value: "skipped", label: t("cron.runs.runStatusSkipped") },
  ];
}

function getRunDeliveryOptions(): Array<{ value: CronDeliveryStatus; label: string }> {
  return [
    { value: "delivered", label: t("cron.runs.deliveryDelivered") },
    { value: "not-delivered", label: t("cron.runs.deliveryNotDelivered") },
    { value: "unknown", label: t("cron.runs.deliveryUnknown") },
    { value: "not-requested", label: t("cron.runs.deliveryNotRequested") },
  ];
}

function toggleSelection<T extends string>(selected: T[], value: T, checked: boolean): T[] {
  const set = new Set(selected);
  if (checked) {
    set.add(value);
  } else {
    set.delete(value);
  }
  return Array.from(set);
}

function summarizeSelection(selectedLabels: string[], allLabel: string) {
  if (selectedLabels.length === 0) {
    return allLabel;
  }
  if (selectedLabels.length <= 2) {
    return selectedLabels.join(", ");
  }
  return `${selectedLabels[0]} +${selectedLabels.length - 1}`;
}

function buildChannelOptions(props: CronProps): string[] {
  const options = ["last", ...props.channels.filter(Boolean)];
  const current = props.form.deliveryChannel?.trim();
  if (current && !options.includes(current)) {
    options.push(current);
  }
  const seen = new Set<string>();
  return options.filter((value) => {
    if (seen.has(value)) {
      return false;
    }
    seen.add(value);
    return true;
  });
}

function resolveChannelLabel(props: CronProps, channel: string): string {
  if (channel === "last") {
    return "last";
  }
  const meta = props.channelMeta?.find((entry) => entry.id === channel);
  if (meta?.label) {
    return meta.label;
  }
  return props.channelLabels?.[channel] ?? channel;
}

function renderRunFilterDropdown(params: {
  id: string;
  title: string;
  summary: string;
  options: Array<{ value: string; label: string }>;
  selected: string[];
  onToggle: (value: string, checked: boolean) => void;
  onClear: () => void;
}) {
  return html`
    <div class="field cron-filter-dropdown" data-filter=${params.id}>
      <span>${params.title}</span>
      <details class="cron-filter-dropdown__details">
        <summary class="btn cron-filter-dropdown__trigger">
          <span>${params.summary}</span>
        </summary>
        <div class="cron-filter-dropdown__panel">
          <div class="cron-filter-dropdown__list">
            ${params.options.map(
              (option) => html`
                <label class="cron-filter-dropdown__option">
                  <input
                    type="checkbox"
                    value=${option.value}
                    .checked=${params.selected.includes(option.value)}
                    @change=${(event: Event) => {
                      const target = event.target as HTMLInputElement;
                      params.onToggle(option.value, target.checked);
                    }}
                  />
                  <span>${option.label}</span>
                </label>
              `,
            )}
          </div>
          <div class="row">
            <button class="btn" type="button" @click=${params.onClear}>
              ${t("cron.runs.clear")}
            </button>
          </div>
        </div>
      </details>
    </div>
  `;
}

/**
 * Selectable model refs for a cron job. `current` is appended when the catalog
 * no longer offers it so editing a job pinned to a retired model does not
 * silently repoint it at the agent default on save.
 */
export function cronModelOptions(suggestions: string[], current: string): string[] {
  const options = uniqueStrings(normalizeStringEntries(suggestions));
  const trimmed = current.trim();
  if (trimmed && !options.includes(trimmed)) {
    options.push(trimmed);
  }
  return options;
}

function renderSuggestionList(id: string, options: string[]) {
  const clean = uniqueStrings(normalizeStringEntries(options));
  if (clean.length === 0) {
    return nothing;
  }
  return html`<datalist id=${id}>
    ${clean.map((value) => html`<option value=${value}></option> `)}
  </datalist>`;
}

type BlockingField = {
  key: CronFieldKey;
  label: string;
  message: string;
  inputId: string;
};

function errorIdForField(key: CronFieldKey) {
  return `cron-error-${key}`;
}

function inputIdForField(key: CronFieldKey) {
  if (key === "name") {
    return "cron-name";
  }
  if (key === "scheduleAt") {
    return "cron-schedule-at";
  }
  if (key === "everyAmount") {
    return "cron-every-amount";
  }
  if (key === "cronExpr") {
    return "cron-cron-expr";
  }
  if (key === "staggerAmount") {
    return "cron-stagger-amount";
  }
  if (key === "payloadText") {
    return "cron-payload-text";
  }
  if (key === "payloadModel") {
    return "cron-payload-model";
  }
  if (key === "payloadThinking") {
    return "cron-payload-thinking";
  }
  if (key === "timeoutSeconds") {
    return "cron-timeout-seconds";
  }
  if (key === "failureAlertAfter") {
    return "cron-failure-alert-after";
  }
  if (key === "failureAlertCooldownSeconds") {
    return "cron-failure-alert-cooldown-seconds";
  }
  return "cron-delivery-to";
}

function fieldLabelForKey(
  key: CronFieldKey,
  form: CronFormState,
  deliveryMode: CronFormState["deliveryMode"],
) {
  if (key === "payloadText") {
    return form.payloadKind === "systemEvent"
      ? t("cron.form.mainTimelineMessage")
      : t("cron.form.assistantTaskPrompt");
  }
  if (key === "deliveryTo") {
    return deliveryMode === "webhook" ? t("cron.form.webhookUrl") : t("cron.form.to");
  }
  const labels: Record<CronFieldKey, string> = {
    name: t("cron.form.fieldName"),
    scheduleAt: t("cron.form.runAt"),
    everyAmount: t("cron.form.every"),
    cronExpr: t("cron.form.expression"),
    staggerAmount: t("cron.form.staggerWindow"),
    payloadText: t("cron.form.assistantTaskPrompt"),
    payloadModel: t("cron.form.model"),
    payloadThinking: t("cron.form.thinking"),
    timeoutSeconds: t("cron.form.timeoutSeconds"),
    deliveryTo: t("cron.form.to"),
    failureAlertAfter: "Failure alert after",
    failureAlertCooldownSeconds: "Failure alert cooldown",
  };
  return labels[key];
}

function collectBlockingFields(
  errors: CronFieldErrors,
  form: CronFormState,
  deliveryMode: CronFormState["deliveryMode"],
): BlockingField[] {
  const orderedKeys: CronFieldKey[] = [
    "name",
    "scheduleAt",
    "everyAmount",
    "cronExpr",
    "staggerAmount",
    "payloadText",
    "payloadModel",
    "payloadThinking",
    "timeoutSeconds",
    "deliveryTo",
    "failureAlertAfter",
    "failureAlertCooldownSeconds",
  ];
  const fields: BlockingField[] = [];
  for (const key of orderedKeys) {
    const message = errors[key];
    if (!message) {
      continue;
    }
    fields.push({
      key,
      label: fieldLabelForKey(key, form, deliveryMode),
      message,
      inputId: inputIdForField(key),
    });
  }
  return fields;
}

function focusFormField(id: string) {
  const el = document.getElementById(id);
  if (!(el instanceof HTMLElement)) {
    return;
  }
  if (typeof el.scrollIntoView === "function") {
    el.scrollIntoView({ block: "center", behavior: "smooth" });
  }
  el.focus();
}

function renderFieldLabel(text: string, required = false) {
  return html`<span>
    ${text}
    ${required
      ? html`
          <span class="cron-required-marker" aria-hidden="true">*</span>
          <span class="cron-required-sr">${t("cron.form.requiredSr")}</span>
        `
      : nothing}
  </span>`;
}

/**
 * The page shows one part at a time: the job list, the tools you press, and what ran. The choice
 * lives in the address (`/cron#history`) and here, and is cleared at sign-out and View-as.
 */
type CronView = "jobs" | "run-now" | "history";
let cronView: CronView | null = null;

export function resetCronViewState(): void {
  cronView = null;
}
onViewSessionReset(resetCronViewState);

function cronViews(props: CronProps): PageView<CronView>[] {
  const views: PageView<CronView>[] = [{ id: "jobs", label: t("cron.views.jobs") }];
  if (props.commandJobs?.length && props.onRunCommandJob) {
    views.push({ id: "run-now", label: t("cron.views.runNow") });
  }
  views.push({ id: "history", label: t("cron.views.history") });
  return views;
}

function activeCronView(views: readonly PageView<CronView>[]): CronView {
  if (cronView && views.some((view) => view.id === cronView)) {
    return cronView;
  }
  return viewFromHash(views, "jobs");
}

/**
 * renderCron gets props, not the app, so a view switch asks the nearest element that can redraw
 * (the app host) to do so. Under test there is none and the caller renders again itself.
 */
function requestHostRender(node: EventTarget | null): void {
  let current = node as (Node & { requestUpdate?: () => void; host?: Node }) | null;
  while (current) {
    if (typeof current.requestUpdate === "function") {
      current.requestUpdate();
      return;
    }
    current = (current.parentNode ?? current.host ?? null) as typeof current;
  }
}

function openCronView(view: CronView, from: EventTarget | null): void {
  cronView = view;
  writeViewHash(view);
  requestHostRender(from);
}

export function renderCron(props: CronProps) {
  const isEditing = Boolean(props.editingJobId);
  const payloadLocked = props.form.payloadLocked;
  const isAgentTurn = !payloadLocked && props.form.payloadKind === "agentTurn";
  const isCronSchedule = props.form.scheduleKind === "cron";
  const channelOptions = buildChannelOptions(props);
  const supportsAnnounce =
    props.form.sessionTarget !== "main" &&
    (props.form.payloadKind === "agentTurn" || payloadLocked);
  const selectedDeliveryMode =
    props.form.deliveryMode === "announce" && !supportsAnnounce ? "none" : props.form.deliveryMode;
  const formOpen = props.cronFormCollapsed === false || isEditing;
  const formCollapsed = !formOpen;
  const formTitle = isEditing ? t("cron.form.editJob") : t("cron.form.newJob");
  const blockingFields = collectBlockingFields(props.fieldErrors, props.form, selectedDeliveryMode);
  const blockedByValidation = !props.busy && blockingFields.length > 0;
  const submitDisabledReason =
    blockedByValidation && !props.canSubmit
      ? blockingFields.length === 1
        ? t("cron.form.fixFields", { count: String(blockingFields.length) })
        : t("cron.form.fixFieldsPlural", { count: String(blockingFields.length) })
      : "";
  const views = cronViews(props);
  const view = activeCronView(views);
  return html`
    <div
      class="cron-views"
      @click=${(event: Event) => {
        // The shared tab bar has already stored the choice; ask the page to draw it.
        if ((event.target as Element | null)?.closest?.("a[data-view]")) {
          requestHostRender(event.currentTarget);
        }
      }}
    >
      ${renderPageViews({
        label: t("cron.views.label"),
        views,
        active: view,
        onSelect: (id) => {
          cronView = id;
        },
        testId: "cron-views",
      })}
    </div>
    ${view === "run-now" && props.commandJobs && props.onRunCommandJob
      ? renderCronCommandJobs({ jobs: props.commandJobs, onRun: props.onRunCommandJob })
      : view === "history"
        ? renderRunsView(props)
        : renderJobsView(props)}
    ${formOpen
      ? html`
          <div class="cron-form-modal-backdrop" @click=${props.onCancelEdit}>
            <section
              class="card cron-workspace-form cron-form-modal"
              role="dialog"
              aria-modal="true"
              aria-labelledby="cron-form-title"
              @click=${(event: Event) => event.stopPropagation()}
            >
              <div class="cron-form-header">
                <div class="cron-form-header__copy">
                  <div id="cron-form-title" class="card-title">${formTitle}</div>
                  ${formCollapsed
                    ? nothing
                    : html`
                        <div class="card-sub">
                          ${isEditing
                            ? t("cron.form.updateSubtitle")
                            : t("cron.form.createSubtitle")}
                        </div>
                      `}
                </div>
                <button
                  type="button"
                  class="btn cron-form-collapse-toggle"
                  data-test-id="cron-form-close"
                  title=${t("common.dismiss")}
                  aria-label=${t("common.dismiss")}
                  @click=${props.onCancelEdit}
                >
                  <span aria-hidden="true">×</span>
                </button>
              </div>
              <div class="cron-form" ?hidden=${formCollapsed}>
                <div class="cron-required-legend">
                  <span class="cron-required-marker" aria-hidden="true">*</span> ${t(
                    "cron.form.required",
                  )}
                </div>
                <section class="cron-form-section">
                  <div class="cron-form-section__title">${t("cron.form.basics")}</div>
                  <div class="cron-form-section__sub">${t("cron.form.basicsSub")}</div>
                  <div class="form-grid cron-form-grid">
                    <label class="field">
                      ${renderFieldLabel(t("cron.form.fieldName"), true)}
                      <input
                        id="cron-name"
                        .value=${props.form.name}
                        placeholder=${t("cron.form.namePlaceholder")}
                        aria-invalid=${props.fieldErrors.name ? "true" : "false"}
                        aria-describedby=${ifDefined(
                          props.fieldErrors.name ? errorIdForField("name") : undefined,
                        )}
                        @input=${(e: Event) =>
                          props.onFormChange({ name: (e.target as HTMLInputElement).value })}
                      />
                      ${renderFieldError(props.fieldErrors.name, errorIdForField("name"))}
                    </label>
                    <label class="field">
                      <span>${t("cron.form.description")}</span>
                      <input
                        .value=${props.form.description}
                        placeholder=${t("cron.form.descriptionPlaceholder")}
                        @input=${(e: Event) =>
                          props.onFormChange({ description: (e.target as HTMLInputElement).value })}
                      />
                    </label>
                    <label class="field">
                      ${renderFieldLabel(t("cron.form.agentId"))}
                      <input
                        id="cron-agent-id"
                        .value=${props.form.agentId}
                        list="cron-agent-suggestions"
                        ?disabled=${props.form.clearAgent}
                        @input=${(e: Event) =>
                          props.onFormChange({ agentId: (e.target as HTMLInputElement).value })}
                        placeholder=${t("cron.form.agentPlaceholder")}
                      />
                      <div class="cron-help">${t("cron.form.agentHelp")}</div>
                    </label>
                    <label class="field checkbox cron-checkbox cron-checkbox-inline">
                      <input
                        type="checkbox"
                        .checked=${props.form.enabled}
                        @change=${(e: Event) =>
                          props.onFormChange({ enabled: (e.target as HTMLInputElement).checked })}
                      />
                      <span class="field-checkbox__label">${t("cron.summary.enabled")}</span>
                    </label>
                  </div>
                </section>

                <section class="cron-form-section">
                  <div class="cron-form-section__title">${t("cron.form.schedule")}</div>
                  <div class="cron-form-section__sub">${t("cron.form.scheduleSub")}</div>
                  <div class="form-grid cron-form-grid">
                    <label class="field cron-span-2">
                      ${renderFieldLabel(t("cron.form.schedule"))}
                      <select
                        id="cron-schedule-kind"
                        .value=${props.form.scheduleKind}
                        @change=${(e: Event) =>
                          props.onFormChange({
                            scheduleKind: (e.target as HTMLSelectElement)
                              .value as CronFormState["scheduleKind"],
                          })}
                      >
                        <option value="every">${t("cron.form.every")}</option>
                        <option value="at">${t("cron.form.at")}</option>
                        <option value="cron">${t("cron.form.cronOption")}</option>
                      </select>
                    </label>
                  </div>
                  ${renderScheduleFields(props)}
                </section>

                <section class="cron-form-section">
                  <div class="cron-form-section__title">${t("cron.form.execution")}</div>
                  <div class="cron-form-section__sub">${t("cron.form.executionSub")}</div>
                  <div class="form-grid cron-form-grid">
                    <label class="field">
                      ${renderFieldLabel(t("cron.form.session"))}
                      <select
                        id="cron-session-target"
                        .value=${props.form.sessionTarget}
                        @change=${(e: Event) =>
                          props.onFormChange({
                            sessionTarget: (e.target as HTMLSelectElement)
                              .value as CronFormState["sessionTarget"],
                          })}
                      >
                        <option value="main">${t("cron.form.main")}</option>
                        <option value="isolated">${t("cron.form.isolated")}</option>
                      </select>
                      <div class="cron-help">${t("cron.form.sessionHelp")}</div>
                    </label>
                    <label class="field">
                      ${renderFieldLabel(t("cron.form.wakeMode"))}
                      <select
                        id="cron-wake-mode"
                        .value=${props.form.wakeMode}
                        @change=${(e: Event) =>
                          props.onFormChange({
                            wakeMode: (e.target as HTMLSelectElement)
                              .value as CronFormState["wakeMode"],
                          })}
                      >
                        <option value="now">${t("cron.form.now")}</option>
                        <option value="next-heartbeat">${t("cron.form.nextHeartbeat")}</option>
                      </select>
                      <div class="cron-help">${t("cron.form.wakeModeHelp")}</div>
                    </label>
                    ${payloadLocked
                      ? html`
                          <label class="field cron-span-2">
                            ${renderFieldLabel(t("cron.form.payloadKind"))}
                            <input id="cron-payload-kind" .value=${"Command"} readonly />
                          </label>
                        `
                      : html`
                          <label class="field ${isAgentTurn ? "" : "cron-span-2"}">
                            ${renderFieldLabel(t("cron.form.payloadKind"))}
                            <select
                              id="cron-payload-kind"
                              .value=${props.form.payloadKind}
                              @change=${(e: Event) =>
                                props.onFormChange({
                                  payloadKind: (e.target as HTMLSelectElement)
                                    .value as CronFormState["payloadKind"],
                                })}
                            >
                              <option value="systemEvent">${t("cron.form.systemEvent")}</option>
                              <option value="agentTurn">${t("cron.form.agentTurn")}</option>
                            </select>
                            <div class="cron-help">
                              ${props.form.payloadKind === "systemEvent"
                                ? t("cron.form.systemEventHelp")
                                : t("cron.form.agentTurnHelp")}
                            </div>
                          </label>
                        `}
                    ${isAgentTurn
                      ? html`
                          <label class="field">
                            ${renderFieldLabel(t("cron.form.timeoutSeconds"))}
                            <input
                              id="cron-timeout-seconds"
                              .value=${props.form.timeoutSeconds}
                              placeholder=${t("cron.form.timeoutPlaceholder")}
                              aria-invalid=${props.fieldErrors.timeoutSeconds ? "true" : "false"}
                              aria-describedby=${ifDefined(
                                props.fieldErrors.timeoutSeconds
                                  ? errorIdForField("timeoutSeconds")
                                  : undefined,
                              )}
                              @input=${(e: Event) =>
                                props.onFormChange({
                                  timeoutSeconds: (e.target as HTMLInputElement).value,
                                })}
                            />
                            <div class="cron-help">${t("cron.form.timeoutHelp")}</div>
                            ${renderFieldError(
                              props.fieldErrors.timeoutSeconds,
                              errorIdForField("timeoutSeconds"),
                            )}
                          </label>
                        `
                      : nothing}
                  </div>
                  <label class="field cron-span-2">
                    ${renderFieldLabel(
                      payloadLocked
                        ? "Command"
                        : props.form.payloadKind === "systemEvent"
                          ? t("cron.form.mainTimelineMessage")
                          : t("cron.form.assistantTaskPrompt"),
                      true,
                    )}
                    <textarea
                      id="cron-payload-text"
                      .value=${props.form.payloadText}
                      ?readonly=${payloadLocked}
                      aria-invalid=${props.fieldErrors.payloadText ? "true" : "false"}
                      aria-describedby=${ifDefined(
                        props.fieldErrors.payloadText ? errorIdForField("payloadText") : undefined,
                      )}
                      @input=${(e: Event) =>
                        props.onFormChange({
                          payloadText: (e.target as HTMLTextAreaElement).value,
                        })}
                      rows="4"
                    ></textarea>
                    ${renderFieldError(
                      props.fieldErrors.payloadText,
                      errorIdForField("payloadText"),
                    )}
                  </label>
                </section>

                <section class="cron-form-section">
                  <div class="cron-form-section__title">${t("cron.form.deliverySection")}</div>
                  <div class="cron-form-section__sub">${t("cron.form.deliverySub")}</div>
                  <div class="form-grid cron-form-grid">
                    <label class="field ${selectedDeliveryMode === "none" ? "cron-span-2" : ""}">
                      ${renderFieldLabel(t("cron.form.resultDelivery"))}
                      <select
                        id="cron-delivery-mode"
                        .value=${selectedDeliveryMode}
                        @change=${(e: Event) =>
                          props.onFormChange({
                            deliveryMode: (e.target as HTMLSelectElement)
                              .value as CronFormState["deliveryMode"],
                          })}
                      >
                        ${supportsAnnounce
                          ? html`
                              <option value="announce">${t("cron.form.announceDefault")}</option>
                            `
                          : nothing}
                        <option value="webhook">${t("cron.form.webhookPost")}</option>
                        <option value="none">${t("cron.form.noneInternal")}</option>
                      </select>
                      <div class="cron-help">${t("cron.form.deliveryHelp")}</div>
                    </label>
                    ${selectedDeliveryMode !== "none"
                      ? html`
                          <label
                            class="field ${selectedDeliveryMode === "webhook" ? "cron-span-2" : ""}"
                          >
                            ${renderFieldLabel(
                              selectedDeliveryMode === "webhook"
                                ? t("cron.form.webhookUrl")
                                : t("cron.form.channel"),
                              selectedDeliveryMode === "webhook",
                            )}
                            ${selectedDeliveryMode === "webhook"
                              ? html`
                                  <input
                                    id="cron-delivery-to"
                                    .value=${props.form.deliveryTo}
                                    list="cron-delivery-to-suggestions"
                                    aria-invalid=${props.fieldErrors.deliveryTo ? "true" : "false"}
                                    aria-describedby=${ifDefined(
                                      props.fieldErrors.deliveryTo
                                        ? errorIdForField("deliveryTo")
                                        : undefined,
                                    )}
                                    @input=${(e: Event) =>
                                      props.onFormChange({
                                        deliveryTo: (e.target as HTMLInputElement).value,
                                      })}
                                    placeholder=${t("cron.form.webhookPlaceholder")}
                                  />
                                `
                              : html`
                                  <select
                                    id="cron-delivery-channel"
                                    .value=${props.form.deliveryChannel || "last"}
                                    @change=${(e: Event) =>
                                      props.onFormChange({
                                        deliveryChannel: (e.target as HTMLSelectElement).value,
                                      })}
                                  >
                                    ${channelOptions.map(
                                      (channel) =>
                                        html`<option value=${channel}>
                                          ${resolveChannelLabel(props, channel)}
                                        </option>`,
                                    )}
                                  </select>
                                `}
                            ${selectedDeliveryMode === "announce"
                              ? html` <div class="cron-help">${t("cron.form.channelHelp")}</div> `
                              : html` <div class="cron-help">${t("cron.form.webhookHelp")}</div> `}
                          </label>
                          ${selectedDeliveryMode === "announce"
                            ? html`
                                <label class="field cron-span-2">
                                  ${renderFieldLabel(t("cron.form.to"))}
                                  <input
                                    id="cron-delivery-to"
                                    .value=${props.form.deliveryTo}
                                    list="cron-delivery-to-suggestions"
                                    @input=${(e: Event) =>
                                      props.onFormChange({
                                        deliveryTo: (e.target as HTMLInputElement).value,
                                      })}
                                    placeholder=${t("cron.form.toPlaceholder")}
                                  />
                                  <div class="cron-help">${t("cron.form.toHelp")}</div>
                                </label>
                              `
                            : nothing}
                          ${selectedDeliveryMode === "webhook"
                            ? renderFieldError(
                                props.fieldErrors.deliveryTo,
                                errorIdForField("deliveryTo"),
                              )
                            : nothing}
                        `
                      : nothing}
                  </div>
                </section>

                <details class="cron-advanced">
                  <summary class="cron-advanced__summary">${t("cron.form.advanced")}</summary>
                  <div class="cron-help">${t("cron.form.advancedHelp")}</div>
                  <div class="form-grid cron-form-grid">
                    <label class="field checkbox cron-checkbox">
                      <input
                        type="checkbox"
                        .checked=${props.form.deleteAfterRun}
                        @change=${(e: Event) =>
                          props.onFormChange({
                            deleteAfterRun: (e.target as HTMLInputElement).checked,
                          })}
                      />
                      <span class="field-checkbox__label">${t("cron.form.deleteAfterRun")}</span>
                      <div class="cron-help">${t("cron.form.deleteAfterRunHelp")}</div>
                    </label>
                    <label class="field checkbox cron-checkbox">
                      <input
                        type="checkbox"
                        .checked=${props.form.clearAgent}
                        @change=${(e: Event) =>
                          props.onFormChange({
                            clearAgent: (e.target as HTMLInputElement).checked,
                          })}
                      />
                      <span class="field-checkbox__label"
                        >${t("cron.form.clearAgentOverride")}</span
                      >
                      <div class="cron-help">${t("cron.form.clearAgentHelp")}</div>
                    </label>
                    <label class="field cron-span-2">
                      ${renderFieldLabel("Session key")}
                      <input
                        id="cron-session-key"
                        .value=${props.form.sessionKey}
                        @input=${(e: Event) =>
                          props.onFormChange({
                            sessionKey: (e.target as HTMLInputElement).value,
                          })}
                        placeholder="agent:main:main"
                      />
                      <div class="cron-help">
                        Optional routing key for job delivery and wake routing.
                      </div>
                    </label>
                    ${isCronSchedule
                      ? html`
                          <label class="field checkbox cron-checkbox cron-span-2">
                            <input
                              type="checkbox"
                              .checked=${props.form.scheduleExact}
                              @change=${(e: Event) =>
                                props.onFormChange({
                                  scheduleExact: (e.target as HTMLInputElement).checked,
                                })}
                            />
                            <span class="field-checkbox__label">${t("cron.form.exactTiming")}</span>
                            <div class="cron-help">${t("cron.form.exactTimingHelp")}</div>
                          </label>
                          <div class="cron-stagger-group cron-span-2">
                            <label class="field">
                              ${renderFieldLabel(t("cron.form.staggerWindow"))}
                              <input
                                id="cron-stagger-amount"
                                .value=${props.form.staggerAmount}
                                ?disabled=${props.form.scheduleExact}
                                aria-invalid=${props.fieldErrors.staggerAmount ? "true" : "false"}
                                aria-describedby=${ifDefined(
                                  props.fieldErrors.staggerAmount
                                    ? errorIdForField("staggerAmount")
                                    : undefined,
                                )}
                                @input=${(e: Event) =>
                                  props.onFormChange({
                                    staggerAmount: (e.target as HTMLInputElement).value,
                                  })}
                                placeholder=${t("cron.form.staggerPlaceholder")}
                              />
                              ${renderFieldError(
                                props.fieldErrors.staggerAmount,
                                errorIdForField("staggerAmount"),
                              )}
                            </label>
                            <label class="field">
                              <span>${t("cron.form.staggerUnit")}</span>
                              <select
                                .value=${props.form.staggerUnit}
                                ?disabled=${props.form.scheduleExact}
                                @change=${(e: Event) =>
                                  props.onFormChange({
                                    staggerUnit: (e.target as HTMLSelectElement)
                                      .value as CronFormState["staggerUnit"],
                                  })}
                              >
                                <option value="seconds">${t("cron.form.seconds")}</option>
                                <option value="minutes">${t("cron.form.minutes")}</option>
                              </select>
                            </label>
                          </div>
                        `
                      : nothing}
                    ${isAgentTurn
                      ? html`
                          <label class="field cron-span-2">
                            ${renderFieldLabel("Account ID")}
                            <input
                              id="cron-delivery-account-id"
                              .value=${props.form.deliveryAccountId}
                              list="cron-delivery-account-suggestions"
                              ?disabled=${selectedDeliveryMode !== "announce"}
                              @input=${(e: Event) =>
                                props.onFormChange({
                                  deliveryAccountId: (e.target as HTMLInputElement).value,
                                })}
                              placeholder="default"
                            />
                            <div class="cron-help">
                              Optional channel account ID for multi-account setups.
                            </div>
                          </label>
                          <label class="field checkbox cron-checkbox cron-span-2">
                            <input
                              type="checkbox"
                              .checked=${props.form.payloadLightContext}
                              @change=${(e: Event) =>
                                props.onFormChange({
                                  payloadLightContext: (e.target as HTMLInputElement).checked,
                                })}
                            />
                            <span class="field-checkbox__label">Light context</span>
                            <div class="cron-help">
                              Use lightweight bootstrap context for this agent job.
                            </div>
                          </label>
                          <label class="field">
                            ${renderFieldLabel(t("cron.form.model"))}
                            <select
                              id="cron-payload-model"
                              @change=${(e: Event) =>
                                props.onFormChange({
                                  payloadModel: (e.target as HTMLSelectElement).value,
                                })}
                            >
                              <option value="" ?selected=${!props.form.payloadModel.trim()}>
                                ${t("cron.form.modelInherit")}
                              </option>
                              ${cronModelOptions(
                                props.modelSuggestions,
                                props.form.payloadModel,
                              ).map(
                                (value) => html`
                                  <option
                                    value=${value}
                                    ?selected=${value === props.form.payloadModel.trim()}
                                  >
                                    ${value}
                                  </option>
                                `,
                              )}
                            </select>
                            <div class="cron-help">${t("cron.form.modelHelp")}</div>
                          </label>
                          <label class="field">
                            ${renderFieldLabel(t("cron.form.thinking"))}
                            <input
                              id="cron-payload-thinking"
                              .value=${props.form.payloadThinking}
                              list="cron-thinking-suggestions"
                              @input=${(e: Event) =>
                                props.onFormChange({
                                  payloadThinking: (e.target as HTMLInputElement).value,
                                })}
                              placeholder=${t("cron.form.thinkingPlaceholder")}
                            />
                            <div class="cron-help">${t("cron.form.thinkingHelp")}</div>
                          </label>
                        `
                      : nothing}
                    ${isAgentTurn
                      ? html`
                          <label class="field cron-span-2">
                            ${renderFieldLabel("Failure alerts")}
                            <select
                              .value=${props.form.failureAlertMode}
                              @change=${(e: Event) =>
                                props.onFormChange({
                                  failureAlertMode: (e.target as HTMLSelectElement)
                                    .value as CronFormState["failureAlertMode"],
                                })}
                            >
                              <option value="inherit">Inherit global setting</option>
                              <option value="disabled">Disable for this job</option>
                              <option value="custom">Custom per-job settings</option>
                            </select>
                            <div class="cron-help">
                              Control when this job sends repeated-failure alerts.
                            </div>
                          </label>
                          ${props.form.failureAlertMode === "custom"
                            ? html`
                                <label class="field">
                                  ${renderFieldLabel("Alert after")}
                                  <input
                                    id="cron-failure-alert-after"
                                    .value=${props.form.failureAlertAfter}
                                    aria-invalid=${props.fieldErrors.failureAlertAfter
                                      ? "true"
                                      : "false"}
                                    aria-describedby=${ifDefined(
                                      props.fieldErrors.failureAlertAfter
                                        ? errorIdForField("failureAlertAfter")
                                        : undefined,
                                    )}
                                    @input=${(e: Event) =>
                                      props.onFormChange({
                                        failureAlertAfter: (e.target as HTMLInputElement).value,
                                      })}
                                    placeholder="2"
                                  />
                                  <div class="cron-help">Consecutive errors before alerting.</div>
                                  ${renderFieldError(
                                    props.fieldErrors.failureAlertAfter,
                                    errorIdForField("failureAlertAfter"),
                                  )}
                                </label>
                                <label class="field">
                                  ${renderFieldLabel("Cooldown (seconds)")}
                                  <input
                                    id="cron-failure-alert-cooldown-seconds"
                                    .value=${props.form.failureAlertCooldownSeconds}
                                    aria-invalid=${props.fieldErrors.failureAlertCooldownSeconds
                                      ? "true"
                                      : "false"}
                                    aria-describedby=${ifDefined(
                                      props.fieldErrors.failureAlertCooldownSeconds
                                        ? errorIdForField("failureAlertCooldownSeconds")
                                        : undefined,
                                    )}
                                    @input=${(e: Event) =>
                                      props.onFormChange({
                                        failureAlertCooldownSeconds: (e.target as HTMLInputElement)
                                          .value,
                                      })}
                                    placeholder="3600"
                                  />
                                  <div class="cron-help">Minimum seconds between alerts.</div>
                                  ${renderFieldError(
                                    props.fieldErrors.failureAlertCooldownSeconds,
                                    errorIdForField("failureAlertCooldownSeconds"),
                                  )}
                                </label>
                                <label class="field">
                                  ${renderFieldLabel("Alert channel")}
                                  <select
                                    .value=${props.form.failureAlertChannel || "last"}
                                    @change=${(e: Event) =>
                                      props.onFormChange({
                                        failureAlertChannel: (e.target as HTMLSelectElement).value,
                                      })}
                                  >
                                    ${channelOptions.map(
                                      (channel) =>
                                        html`<option value=${channel}>
                                          ${resolveChannelLabel(props, channel)}
                                        </option>`,
                                    )}
                                  </select>
                                </label>
                                <label class="field">
                                  ${renderFieldLabel("Alert to")}
                                  <input
                                    .value=${props.form.failureAlertTo}
                                    list="cron-delivery-to-suggestions"
                                    @input=${(e: Event) =>
                                      props.onFormChange({
                                        failureAlertTo: (e.target as HTMLInputElement).value,
                                      })}
                                    placeholder="+1555... or chat id"
                                  />
                                  <div class="cron-help">
                                    Optional recipient override for failure alerts.
                                  </div>
                                </label>
                                <label class="field">
                                  ${renderFieldLabel("Alert mode")}
                                  <select
                                    .value=${props.form.failureAlertDeliveryMode || "announce"}
                                    @change=${(e: Event) =>
                                      props.onFormChange({
                                        failureAlertDeliveryMode: (e.target as HTMLSelectElement)
                                          .value as CronFormState["failureAlertDeliveryMode"],
                                      })}
                                  >
                                    <option value="announce">Announce (via channel)</option>
                                    <option value="webhook">Webhook (HTTP POST)</option>
                                  </select>
                                </label>
                                <label class="field">
                                  ${renderFieldLabel("Alert account ID")}
                                  <input
                                    .value=${props.form.failureAlertAccountId}
                                    @input=${(e: Event) =>
                                      props.onFormChange({
                                        failureAlertAccountId: (e.target as HTMLInputElement).value,
                                      })}
                                    placeholder="Account ID for multi-account setups"
                                  />
                                </label>
                              `
                            : nothing}
                        `
                      : nothing}
                    ${selectedDeliveryMode !== "none"
                      ? html`
                          <label class="field checkbox cron-checkbox cron-span-2">
                            <input
                              type="checkbox"
                              .checked=${props.form.deliveryBestEffort}
                              @change=${(e: Event) =>
                                props.onFormChange({
                                  deliveryBestEffort: (e.target as HTMLInputElement).checked,
                                })}
                            />
                            <span class="field-checkbox__label"
                              >${t("cron.form.bestEffortDelivery")}</span
                            >
                            <div class="cron-help">${t("cron.form.bestEffortHelp")}</div>
                          </label>
                        `
                      : nothing}
                  </div>
                </details>
              </div>
              ${blockedByValidation
                ? html`
                    <div
                      class="cron-form-status"
                      role="status"
                      aria-live="polite"
                      ?hidden=${formCollapsed}
                    >
                      <div class="cron-form-status__title">${t("cron.form.cantAddYet")}</div>
                      <div class="cron-help">${t("cron.form.fillRequired")}</div>
                      <ul class="cron-form-status__list">
                        ${blockingFields.map(
                          (field) => html`
                            <li>
                              <button
                                type="button"
                                class="cron-form-status__link"
                                @click=${() => focusFormField(field.inputId)}
                              >
                                ${field.label}: ${t(field.message)}
                              </button>
                            </li>
                          `,
                        )}
                      </ul>
                    </div>
                  `
                : nothing}
              <div class="row cron-form-actions" ?hidden=${formCollapsed}>
                <button
                  class="btn primary"
                  ?disabled=${props.busy || !props.canSubmit}
                  @click=${props.onAdd}
                >
                  ${props.busy
                    ? t("cron.form.saving")
                    : isEditing
                      ? t("cron.form.saveChanges")
                      : t("cron.form.addJob")}
                </button>
                ${submitDisabledReason
                  ? html`
                      <div class="cron-submit-reason" aria-live="polite">
                        ${submitDisabledReason}
                      </div>
                    `
                  : nothing}
                ${isEditing
                  ? html`
                      <button class="btn" ?disabled=${props.busy} @click=${props.onCancelEdit}>
                        ${t("cron.form.cancel")}
                      </button>
                    `
                  : nothing}
              </div>
            </section>
          </div>
        `
      : nothing}
    ${renderSuggestionList("cron-agent-suggestions", props.agentSuggestions)}
    ${renderSuggestionList("cron-thinking-suggestions", props.thinkingSuggestions)}
    ${renderSuggestionList("cron-tz-suggestions", props.timezoneSuggestions)}
    ${renderSuggestionList("cron-delivery-to-suggestions", props.deliveryToSuggestions)}
    ${renderSuggestionList("cron-delivery-account-suggestions", props.accountSuggestions)}
  `;
}

function renderJobsView(props: CronProps) {
  const openNewJob = props.onQuickCreate
    ? props.onQuickCreate
    : props.onToggleFormCollapsed
      ? () => props.onToggleFormCollapsed?.(false)
      : null;
  const hasActiveJobsFilters =
    props.jobsQuery.trim().length > 0 ||
    props.jobsEnabledFilter !== "all" ||
    props.jobsScheduleKindFilter !== "all" ||
    props.jobsLastStatusFilter !== "all" ||
    props.jobsSortBy !== "nextRunAtMs" ||
    props.jobsSortDir !== "asc";
  const emptyAndUnfiltered = props.jobs.length === 0 && !hasActiveJobsFilters;
  const nextWakeAtMs = props.status?.nextWakeAtMs ?? null;
  return html`
    <section class="cron-jobs" data-testid="cron-jobs">
      <div class="cron-jobs__head">
        <div class="cron-jobs__meta muted">
          ${props.status && !props.status.enabled
            ? html`<span class="chip chip-danger">${t("cron.jobs.schedulerOff")}</span>`
            : nothing}
          <span class="cron-jobs__count">
            ${props.jobs.length < props.jobsTotal
              ? t("cron.jobs.shownOf", {
                  shown: String(props.jobs.length),
                  total: String(props.jobsTotal),
                })
              : t("cron.jobs.count", { count: String(props.jobsTotal || props.jobs.length) })}
          </span>
          ${nextWakeAtMs
            ? html`<span class="cron-jobs__next" title=${formatNextRun(nextWakeAtMs)}
                >${t("cron.jobs.nextWake", { rel: formatRelativeTimestamp(nextWakeAtMs) })}</span
              >`
            : nothing}
          ${props.error ? html`<span class="cron-jobs__error">${props.error}</span>` : nothing}
        </div>
        <div class="cron-jobs__actions">
          <button class="btn btn--sm" ?disabled=${props.loading} @click=${props.onRefresh}>
            ${props.loading ? t("cron.summary.refreshing") : t("cron.summary.refresh")}
          </button>
          ${openNewJob && !emptyAndUnfiltered
            ? html`<button class="btn btn--primary" @click=${openNewJob}>
                ${t("cron.form.newJob")}
              </button>`
            : nothing}
        </div>
      </div>
      <details class="cron-filter-panel" ?open=${hasActiveJobsFilters}>
        <summary class="cron-filter-panel__summary">
          <span>${t("sessionsView.filters")}</span>
          ${hasActiveJobsFilters ? html`<span class="chip">${t("common.active")}</span>` : nothing}
        </summary>
        <div class="filters cron-filter-panel__body">
          <label class="field cron-filter-search">
            <span>${t("cron.jobs.searchJobs")}</span>
            <input
              .value=${props.jobsQuery}
              placeholder=${t("cron.jobs.searchPlaceholder")}
              @input=${(e: Event) =>
                props.onJobsFiltersChange({
                  cronJobsQuery: (e.target as HTMLInputElement).value,
                })}
            />
          </label>
          <label class="field">
            <span>${t("cron.jobs.enabled")}</span>
            <select
              .value=${props.jobsEnabledFilter}
              @change=${(e: Event) =>
                props.onJobsFiltersChange({
                  cronJobsEnabledFilter: (e.target as HTMLSelectElement)
                    .value as CronJobsEnabledFilter,
                })}
            >
              <option value="all">${t("cron.jobs.all")}</option>
              <option value="enabled">${t("common.enabled")}</option>
              <option value="disabled">${t("common.disabled")}</option>
            </select>
          </label>
          <label class="field">
            <span>${t("cron.jobs.schedule")}</span>
            <select
              data-test-id="cron-jobs-schedule-filter"
              .value=${props.jobsScheduleKindFilter}
              @change=${(e: Event) =>
                props.onJobsFiltersChange({
                  cronJobsScheduleKindFilter: (e.target as HTMLSelectElement)
                    .value as CronJobsScheduleKindFilter,
                })}
            >
              <option value="all">${t("cron.jobs.all")}</option>
              <option value="at">${t("cron.form.at")}</option>
              <option value="every">${t("cron.form.every")}</option>
              <option value="cron">${t("cron.form.cronOption")}</option>
            </select>
          </label>
          <label class="field">
            <span>${t("cron.jobs.lastRun")}</span>
            <select
              data-test-id="cron-jobs-last-status-filter"
              .value=${props.jobsLastStatusFilter}
              @change=${(e: Event) =>
                props.onJobsFiltersChange({
                  cronJobsLastStatusFilter: (e.target as HTMLSelectElement)
                    .value as CronJobsLastStatusFilter,
                })}
            >
              <option value="all">${t("cron.jobs.all")}</option>
              <option value="ok">${t("cron.runs.runStatusOk")}</option>
              <option value="error">${t("cron.runs.runStatusError")}</option>
              <option value="skipped">${t("cron.runs.runStatusSkipped")}</option>
              <option value="unknown">${t("cron.runs.runStatusUnknown")}</option>
            </select>
          </label>
          <label class="field">
            <span>${t("cron.jobs.sort")}</span>
            <select
              .value=${props.jobsSortBy}
              @change=${(e: Event) =>
                props.onJobsFiltersChange({
                  cronJobsSortBy: (e.target as HTMLSelectElement).value as CronJobsSortBy,
                })}
            >
              <option value="nextRunAtMs">${t("cron.jobs.nextRun")}</option>
              <option value="updatedAtMs">${t("cron.jobs.recentlyUpdated")}</option>
              <option value="name">${t("cron.jobs.name")}</option>
            </select>
          </label>
          <label class="field">
            <span>${t("cron.jobs.direction")}</span>
            <select
              .value=${props.jobsSortDir}
              @change=${(e: Event) =>
                props.onJobsFiltersChange({
                  cronJobsSortDir: (e.target as HTMLSelectElement).value as CronSortDir,
                })}
            >
              <option value="asc">${t("cron.jobs.ascending")}</option>
              <option value="desc">${t("cron.jobs.descending")}</option>
            </select>
          </label>
          <label class="field">
            <span>${t("cron.jobs.reset")}</span>
            <button
              class="btn"
              data-test-id="cron-jobs-filters-reset"
              ?disabled=${!hasActiveJobsFilters}
              @click=${props.onJobsFiltersReset}
            >
              ${t("cron.jobs.reset")}
            </button>
          </label>
        </div>
      </details>
      ${props.jobs.length === 0
        ? html`
            <div class="cron-empty-state">
              <div class="cron-empty-state__title">
                ${hasActiveJobsFilters ? t("cron.jobs.noMatching") : t("cron.jobs.emptyTitle")}
              </div>
              <div class="cron-empty-state__copy">
                ${hasActiveJobsFilters
                  ? t("cron.jobs.emptyFilteredHint")
                  : t("cron.jobs.emptyHint")}
              </div>
              ${openNewJob && !hasActiveJobsFilters
                ? html`
                    <button class="btn btn--primary" @click=${openNewJob}>
                      ${t("cron.form.newJob")}
                    </button>
                  `
                : nothing}
            </div>
          `
        : html` ${renderJobGroups(props)} `}
      ${props.jobsHasMore
        ? html`
            <div class="row" style="margin-top: 12px">
              <button
                class="btn"
                ?disabled=${props.loading || props.jobsLoadingMore}
                @click=${props.onLoadMoreJobs}
              >
                ${props.jobsLoadingMore ? t("cron.jobs.loading") : t("cron.jobs.loadMore")}
              </button>
            </div>
          `
        : nothing}
    </section>
  `;
}

function renderRunsView(props: CronProps) {
  const selectedJob =
    props.runsJobId == null ? undefined : props.jobs.find((job) => job.id === props.runsJobId);
  const selectedRunTitle =
    props.runsScope === "all"
      ? t("cron.jobList.allJobs")
      : (selectedJob?.name ?? props.runsJobId ?? t("cron.jobList.selectJob"));
  const runs = props.runs.toSorted((a, b) =>
    props.runsSortDir === "asc" ? a.ts - b.ts : b.ts - a.ts,
  );
  const runStatusOptions = getRunStatusOptions();
  const runDeliveryOptions = getRunDeliveryOptions();
  const selectedStatusLabels = runStatusOptions
    .filter((option) => props.runsStatuses.includes(option.value))
    .map((option) => option.label);
  const selectedDeliveryLabels = runDeliveryOptions
    .filter((option) => props.runsDeliveryStatuses.includes(option.value))
    .map((option) => option.label);
  const statusSummary = summarizeSelection(selectedStatusLabels, t("cron.runs.allStatuses"));
  const deliverySummary = summarizeSelection(selectedDeliveryLabels, t("cron.runs.allDelivery"));
  const hasActiveRunsFilters =
    props.runsScope !== "all" ||
    props.runsQuery.trim().length > 0 ||
    props.runsStatuses.length > 0 ||
    props.runsDeliveryStatuses.length > 0 ||
    props.runsSortDir !== "desc";
  return html`
    <section class="card cron-runs" data-testid="cron-history">
      <div class="row" style="justify-content: space-between; align-items: flex-start; gap: 12px;">
        <div>
          <div class="card-title">${t("cron.runs.title")}</div>
          <div class="card-sub">
            ${props.runsScope === "all"
              ? t("cron.runs.subtitleAll")
              : t("cron.runs.subtitleJob", { title: selectedRunTitle })}
          </div>
        </div>
        <div class="muted">
          ${t("cron.jobs.shownOf", {
            shown: String(runs.length),
            total: String(props.runsTotal),
          })}
        </div>
      </div>
      <details class="cron-filter-panel" ?open=${hasActiveRunsFilters}>
        <summary class="cron-filter-panel__summary">
          <span>${t("sessionsView.filters")}</span>
          ${hasActiveRunsFilters ? html`<span class="chip">${t("common.active")}</span>` : nothing}
        </summary>
        <div class="cron-run-filters">
          <div class="cron-run-filters__row cron-run-filters__row--primary">
            <label class="field">
              <span>${t("cron.runs.scope")}</span>
              <select
                .value=${props.runsScope}
                @change=${(e: Event) =>
                  props.onRunsFiltersChange({
                    cronRunsScope: (e.target as HTMLSelectElement).value as CronRunScope,
                  })}
              >
                <option value="all">${t("cron.runs.allJobs")}</option>
                <option value="job" ?disabled=${props.runsJobId == null}>
                  ${t("cron.runs.selectedJob")}
                </option>
              </select>
            </label>
            <label class="field cron-run-filter-search">
              <span>${t("cron.runs.searchRuns")}</span>
              <input
                .value=${props.runsQuery}
                placeholder=${t("cron.runs.searchPlaceholder")}
                @input=${(e: Event) =>
                  props.onRunsFiltersChange({
                    cronRunsQuery: (e.target as HTMLInputElement).value,
                  })}
              />
            </label>
            <label class="field">
              <span>${t("cron.jobs.sort")}</span>
              <select
                .value=${props.runsSortDir}
                @change=${(e: Event) =>
                  props.onRunsFiltersChange({
                    cronRunsSortDir: (e.target as HTMLSelectElement).value as CronSortDir,
                  })}
              >
                <option value="desc">${t("cron.runs.newestFirst")}</option>
                <option value="asc">${t("cron.runs.oldestFirst")}</option>
              </select>
            </label>
          </div>
          <div class="cron-run-filters__row cron-run-filters__row--secondary">
            ${renderRunFilterDropdown({
              id: "status",
              title: t("cron.runs.status"),
              summary: statusSummary,
              options: runStatusOptions,
              selected: props.runsStatuses,
              onToggle: (value, checked) => {
                const next = toggleSelection(
                  props.runsStatuses,
                  value as CronRunsStatusValue,
                  checked,
                );
                void props.onRunsFiltersChange({ cronRunsStatuses: next });
              },
              onClear: () => {
                void props.onRunsFiltersChange({ cronRunsStatuses: [] });
              },
            })}
            ${renderRunFilterDropdown({
              id: "delivery",
              title: t("cron.runs.delivery"),
              summary: deliverySummary,
              options: runDeliveryOptions,
              selected: props.runsDeliveryStatuses,
              onToggle: (value, checked) => {
                const next = toggleSelection(
                  props.runsDeliveryStatuses,
                  value as CronDeliveryStatus,
                  checked,
                );
                void props.onRunsFiltersChange({ cronRunsDeliveryStatuses: next });
              },
              onClear: () => {
                void props.onRunsFiltersChange({ cronRunsDeliveryStatuses: [] });
              },
            })}
          </div>
        </div>
      </details>
      ${props.runsScope === "job" && props.runsJobId == null
        ? html` <div class="muted" style="margin-top: 12px">${t("cron.runs.selectJobHint")}</div> `
        : runs.length === 0
          ? html` <div class="muted" style="margin-top: 12px">${t("cron.runs.noMatching")}</div> `
          : html`
              <div class="list" style="margin-top: 12px;">
                ${runs.map((entry) => renderRun(entry, props.basePath, props.onNavigateToChat))}
              </div>
            `}
      ${(props.runsScope === "all" || props.runsJobId != null) && props.runsHasMore
        ? html`
            <div class="row" style="margin-top: 12px">
              <button class="btn" ?disabled=${props.runsLoadingMore} @click=${props.onLoadMoreRuns}>
                ${props.runsLoadingMore ? t("cron.jobs.loading") : t("cron.runs.loadMore")}
              </button>
            </div>
          `
        : nothing}
    </section>
  `;
}

function renderScheduleFields(props: CronProps) {
  const form = props.form;
  if (form.scheduleKind === "at") {
    return html`
      <label class="field cron-span-2" style="margin-top: 12px;">
        ${renderFieldLabel(t("cron.form.runAt"), true)}
        <input
          id="cron-schedule-at"
          type="datetime-local"
          .value=${form.scheduleAt}
          aria-invalid=${props.fieldErrors.scheduleAt ? "true" : "false"}
          aria-describedby=${ifDefined(
            props.fieldErrors.scheduleAt ? errorIdForField("scheduleAt") : undefined,
          )}
          @input=${(e: Event) =>
            props.onFormChange({
              scheduleAt: (e.target as HTMLInputElement).value,
            })}
        />
        ${renderFieldError(props.fieldErrors.scheduleAt, errorIdForField("scheduleAt"))}
      </label>
    `;
  }
  if (form.scheduleKind === "every") {
    return html`
      <div class="form-grid cron-form-grid" style="margin-top: 12px;">
        <label class="field">
          ${renderFieldLabel(t("cron.form.every"), true)}
          <input
            id="cron-every-amount"
            .value=${form.everyAmount}
            aria-invalid=${props.fieldErrors.everyAmount ? "true" : "false"}
            aria-describedby=${ifDefined(
              props.fieldErrors.everyAmount ? errorIdForField("everyAmount") : undefined,
            )}
            @input=${(e: Event) =>
              props.onFormChange({
                everyAmount: (e.target as HTMLInputElement).value,
              })}
            placeholder=${t("cron.form.everyAmountPlaceholder")}
          />
          ${renderFieldError(props.fieldErrors.everyAmount, errorIdForField("everyAmount"))}
        </label>
        <label class="field">
          <span>${t("cron.form.unit")}</span>
          <select
            .value=${form.everyUnit}
            @change=${(e: Event) =>
              props.onFormChange({
                everyUnit: (e.target as HTMLSelectElement).value as CronFormState["everyUnit"],
              })}
          >
            <option value="minutes">${t("cron.form.minutes")}</option>
            <option value="hours">${t("cron.form.hours")}</option>
            <option value="days">${t("cron.form.days")}</option>
          </select>
        </label>
      </div>
    `;
  }
  return html`
    <div class="form-grid cron-form-grid" style="margin-top: 12px;">
      <label class="field">
        ${renderFieldLabel(t("cron.form.expression"), true)}
        <input
          id="cron-cron-expr"
          .value=${form.cronExpr}
          aria-invalid=${props.fieldErrors.cronExpr ? "true" : "false"}
          aria-describedby=${ifDefined(
            props.fieldErrors.cronExpr ? errorIdForField("cronExpr") : undefined,
          )}
          @input=${(e: Event) =>
            props.onFormChange({ cronExpr: (e.target as HTMLInputElement).value })}
          placeholder=${t("cron.form.expressionPlaceholder")}
        />
        ${renderFieldError(props.fieldErrors.cronExpr, errorIdForField("cronExpr"))}
      </label>
      <label class="field">
        <span>${t("cron.form.timezoneOptional")}</span>
        <input
          .value=${form.cronTz}
          list="cron-tz-suggestions"
          @input=${(e: Event) =>
            props.onFormChange({ cronTz: (e.target as HTMLInputElement).value })}
          placeholder=${t("cron.form.timezonePlaceholder")}
        />
        <div class="cron-help">${t("cron.form.timezoneHelp")}</div>
      </label>
      <div class="cron-help cron-span-2">${t("cron.form.jitterHelp")}</div>
    </div>
  `;
}

function renderFieldError(message?: string, id?: string) {
  if (!message) {
    return nothing;
  }
  return html`<div id=${ifDefined(id)} class="cron-help cron-error">${t(message)}</div>`;
}

/**
 * Split the list into what runs on a schedule and what only runs when someone presses Run.
 *
 * There is no separate "tool" record: a job that is disabled never fires on its own but still
 * executes via `cron run`, which is exactly what a run-once-on-command tool is. That also covers a
 * temporarily paused schedule, and the heading is worded to be true of both. The groups are only
 * shown when the list actually contains a mix, so a workspace with no tools looks unchanged.
 */
function renderJobGroups(props: CronProps) {
  const scheduled = props.jobs.filter((job) => job.enabled);
  const onDemand = props.jobs.filter((job) => !job.enabled);
  if (scheduled.length === 0 || onDemand.length === 0) {
    return html`
      <div class="list" style="margin-top: 12px;">
        ${props.jobs.map((job) => renderJob(job, props))}
      </div>
    `;
  }
  return html`
    <div class="cron-job-group" style="margin-top: 12px;">
      <div class="cron-job-group__title">${t("cron.jobs.groupScheduled")}</div>
      <div class="list">${scheduled.map((job) => renderJob(job, props))}</div>
    </div>
    <div class="cron-job-group" style="margin-top: 16px;">
      <div class="cron-job-group__title">${t("cron.jobs.groupOnDemand")}</div>
      <div class="list">${onDemand.map((job) => renderJob(job, props))}</div>
    </div>
  `;
}

const WEEKDAYS = [
  "Sundays",
  "Mondays",
  "Tuesdays",
  "Wednesdays",
  "Thursdays",
  "Fridays",
  "Saturdays",
];

function clockTime(minute: string, hour: string): string | null {
  if (!/^\d{1,2}$/u.test(minute) || !/^\d{1,2}$/u.test(hour)) {
    return null;
  }
  return `${hour.padStart(2, "0")}:${minute.padStart(2, "0")}`;
}

/**
 * The common cron shapes said in words ("Daily at 09:00", "Weekdays at 07:30"). Anything rarer
 * keeps the expression, which still sits in full under Details.
 */
export function describeCronSchedule(job: CronJob): string {
  const schedule = job.schedule;
  if (schedule.kind !== "cron") {
    return formatCronSchedule(job);
  }
  const parts = schedule.expr.trim().split(/\s+/u);
  const zone = schedule.tz ? ` (${schedule.tz})` : "";
  if (parts.length !== 5) {
    return formatCronSchedule(job);
  }
  const [minute, hour, dayOfMonth, month, dayOfWeek] = parts;
  const everyMinutes = /^\*\/(\d+)$/u.exec(minute);
  if (everyMinutes && hour === "*" && dayOfMonth === "*" && month === "*" && dayOfWeek === "*") {
    return `Every ${everyMinutes[1]} min`;
  }
  const everyHours = /^\*\/(\d+)$/u.exec(hour);
  if (/^\d{1,2}$/u.test(minute) && month === "*" && dayOfMonth === "*" && dayOfWeek === "*") {
    if (hour === "*") {
      return `Hourly at :${minute.padStart(2, "0")}`;
    }
    if (everyHours) {
      return `Every ${everyHours[1]} hours`;
    }
  }
  const time = clockTime(minute, hour);
  if (!time || month !== "*") {
    return formatCronSchedule(job);
  }
  if (dayOfMonth === "*" && dayOfWeek === "*") {
    return `Daily at ${time}${zone}`;
  }
  if (dayOfMonth === "*" && (dayOfWeek === "1-5" || dayOfWeek === "MON-FRI")) {
    return `Weekdays at ${time}${zone}`;
  }
  if (dayOfMonth === "*" && /^[0-7]$/u.test(dayOfWeek)) {
    return `${WEEKDAYS[Number(dayOfWeek) % 7]} at ${time}${zone}`;
  }
  if (/^\d{1,2}$/u.test(dayOfMonth) && dayOfWeek === "*") {
    return `Monthly on day ${dayOfMonth} at ${time}${zone}`;
  }
  return formatCronSchedule(job);
}

/**
 * One job, one line: its name, when it runs, how the last run went, and Run. Everything else --
 * the command or prompt, where it posts, and the rarer actions -- waits behind a closed Details.
 */
function renderJob(job: CronJob, props: CronProps) {
  const isSelected = props.runsJobId === job.id;
  const itemClass = `list-item list-item-clickable cron-job cron-row${isSelected ? " list-item-selected" : ""}`;
  const selectAnd = (action: () => void) => {
    props.onLoadRuns(job.id);
    action();
  };
  const actionButton = (label: string, action: () => void, className = "btn btn--sm") => html`
    <button
      class=${className}
      ?disabled=${props.busy}
      @click=${(event: Event) => {
        event.stopPropagation();
        selectAnd(action);
      }}
    >
      ${label}
    </button>
  `;
  return html`
    <div class=${itemClass} @click=${() => props.onLoadRuns(job.id)}>
      <div class="cron-row__line">
        <div class="list-main cron-row__main">
          <div class="list-title">${job.name}</div>
          <div class="list-sub cron-row__sub">
            <span>${describeCronSchedule(job)}</span>${renderJobState(job)}
          </div>
        </div>
        <div class="cron-row__actions">
          ${actionButton(t("cron.jobList.run"), () => props.onRun(job, "force"))}
        </div>
      </div>
      <details
        class="adminbot-fold cron-row__details"
        data-testid="cron-job-details"
        @click=${(event: Event) => event.stopPropagation()}
      >
        <summary>${t("cron.jobList.details")}</summary>
        <div class="cron-row__detail-body">
          ${job.schedule.kind === "cron"
            ? html`<div class="cron-job-detail">
                <span class="cron-job-detail-label">${t("cron.jobs.schedule")}</span>
                <code class="muted cron-job-detail-value">${formatCronSchedule(job)}</code>
              </div>`
            : nothing}
          ${job.agentId
            ? html`<div class="muted cron-job-agent">
                ${t("cron.jobDetail.agent")}: ${job.agentId}
              </div>`
            : nothing}
          ${renderJobPayload(job)}
          <div class="chip-row cron-job-chips">
            <span class=${`chip ${job.enabled ? "chip-ok" : "chip-danger"}`}>
              ${job.enabled ? t("cron.jobList.enabled") : t("cron.jobList.disabled")}
            </span>
            <span class="chip">${job.sessionTarget}</span>
            <span class="chip">${job.wakeMode}</span>
          </div>
          <div class="row cron-job-actions">
            ${actionButton(t("cron.jobList.edit"), () => props.onEdit(job))}
            ${actionButton(t("cron.jobList.clone"), () => props.onClone(job))}
            ${actionButton(job.enabled ? t("cron.jobList.disable") : t("cron.jobList.enable"), () =>
              props.onToggle(job, !job.enabled),
            )}
            <button
              class="btn btn--sm"
              ?disabled=${props.busy}
              @click=${(event: Event) => {
                event.stopPropagation();
                selectAnd(() => props.onRun(job, "due"));
              }}
            >
              Run if due
            </button>
            <button
              class="btn btn--sm"
              ?disabled=${props.busy}
              @click=${(event: Event) => {
                event.stopPropagation();
                props.onLoadRuns(job.id);
                openCronView("history", event.currentTarget);
              }}
            >
              ${t("cron.jobList.history")}
            </button>
            ${actionButton(
              t("cron.jobList.remove"),
              () => props.onRemove(job),
              "btn btn--sm danger",
            )}
          </div>
        </div>
      </details>
    </div>
  `;
}

function renderJobPayload(job: CronJob) {
  const payload = getCronJobPayload(job);
  if (!payload) {
    return html``;
  }
  if (payload.kind === "systemEvent") {
    return html`<div class="cron-job-detail">
      <span class="cron-job-detail-label">${t("cron.jobDetail.system")}</span>
      <span class="muted cron-job-detail-value">${payload.text}</span>
    </div>`;
  }

  const delivery = job.delivery;
  const deliveryTarget =
    delivery?.mode === "webhook"
      ? delivery.to
        ? ` (${delivery.to})`
        : ""
      : delivery?.channel || delivery?.to
        ? ` (${delivery.channel ?? "last"}${delivery.to ? ` -> ${delivery.to}` : ""})`
        : "";

  if (payload.kind === "command") {
    return html`
      <div class="cron-job-detail">
        <div class="cron-job-detail-section">
          <span class="cron-job-detail-label">${t("cron.jobDetail.command")}</span>
          <code class="muted cron-job-detail-value">${payload.argv.join(" ")}</code>
        </div>
        ${payload.cwd
          ? html`<div class="cron-job-detail-section">
              <span class="cron-job-detail-label">${t("cron.jobDetail.cwd")}</span>
              <span class="muted cron-job-detail-value">${payload.cwd}</span>
            </div>`
          : nothing}
        ${delivery
          ? html`<div class="cron-job-detail-section">
              <span class="cron-job-detail-label">${t("cron.jobDetail.delivery")}</span>
              <span class="muted cron-job-detail-value">${delivery.mode}${deliveryTarget}</span>
            </div>`
          : nothing}
      </div>
    `;
  }

  return html`
    <div class="cron-job-detail">
      <div class="cron-job-detail-section">
        <span class="cron-job-detail-label">${t("cron.jobDetail.prompt")}</span>
        <div class="muted cron-job-detail-value chat-text" @click=${stopPropagationForInteractive}>
          ${unsafeHTML(toSanitizedMarkdownHtml(payload.message))}
        </div>
      </div>
      ${delivery
        ? html`<div class="cron-job-detail-section">
            <span class="cron-job-detail-label">${t("cron.jobDetail.delivery")}</span>
            <span class="muted cron-job-detail-value">${delivery.mode}${deliveryTarget}</span>
          </div>`
        : nothing}
    </div>
  `;
}

function stopPropagationForInteractive(event: MouseEvent) {
  const target = event.target as HTMLElement | null;
  if (target?.closest("a,button,input,textarea,select,summary,[role='button'],[role='link']")) {
    event.stopPropagation();
  }
}

function formatStateRelative(ms?: number) {
  if (typeof ms !== "number" || !Number.isFinite(ms)) {
    return t("common.na");
  }
  return formatRelativeTimestamp(ms);
}

function formatRunNextLabel(nextRunAtMs: number, nowMs = Date.now()) {
  const rel = formatRelativeTimestamp(nextRunAtMs);
  return nextRunAtMs > nowMs ? t("cron.runEntry.next", { rel }) : t("cron.runEntry.due", { rel });
}

function renderJobState(job: CronJob) {
  const rawStatus = resolveCronJobLastRunStatus(job);
  const nextRunAtMs = job.state?.nextRunAtMs;
  const lastRunAtMs = job.state?.lastRunAtMs;
  const hasNext = typeof nextRunAtMs === "number" && Number.isFinite(nextRunAtMs);
  const hasLast = typeof lastRunAtMs === "number" && Number.isFinite(lastRunAtMs);
  // A run that went fine needs no word; only a failed or skipped one earns a coloured pill.
  const flagged = rawStatus === "error" || rawStatus === "skipped";
  return html`
    ${hasNext
      ? html`<span class="cron-row__when" title=${formatMs(nextRunAtMs)}
          >${t("cron.jobState.next")} ${formatStateRelative(nextRunAtMs)}</span
        >`
      : nothing}
    ${hasLast
      ? html`<span class="cron-row__when" title=${formatMs(lastRunAtMs)}
          >${t("cron.jobState.last")} ${formatStateRelative(lastRunAtMs)}</span
        >`
      : nothing}
    ${flagged
      ? html`<span
          class=${`cron-job-status-pill ${rawStatus === "error" ? "cron-job-status-error" : "cron-job-status-skipped"}`}
          >${rawStatus === "error"
            ? t("cron.runs.runStatusError")
            : t("cron.runs.runStatusSkipped")}</span
        >`
      : nothing}
  `;
}

function runStatusLabel(value: string): string {
  switch (value) {
    case "ok":
      return t("cron.runs.runStatusOk");
    case "error":
      return t("cron.runs.runStatusError");
    case "skipped":
      return t("cron.runs.runStatusSkipped");
    default:
      return t("cron.runs.runStatusUnknown");
  }
}

function runDeliveryLabel(value: string): string {
  switch (value) {
    case "delivered":
      return t("cron.runs.deliveryDelivered");
    case "not-delivered":
      return t("cron.runs.deliveryNotDelivered");
    case "not-requested":
      return t("cron.runs.deliveryNotRequested");
    case "unknown":
      return t("cron.runs.deliveryUnknown");
    default:
      return t("cron.runs.deliveryUnknown");
  }
}

/**
 * A run's output past this many lines or characters opens clamped, with a toggle under it: one
 * chatty run printed 13,000px inline and pushed every other run off the History view.
 */
const RUN_BODY_LONG_LINES = 12;
const RUN_BODY_LONG_CHARS = 1200;

export function isLongRunBody(body: string): boolean {
  return body.length > RUN_BODY_LONG_CHARS || body.split("\n").length > RUN_BODY_LONG_LINES;
}

function renderRun(
  entry: CronRunLogEntry,
  basePath: string,
  onNavigateToChat?: (sessionKey: string) => void,
) {
  const chatUrl =
    typeof entry.sessionKey === "string" && entry.sessionKey.trim().length > 0
      ? `${pathForTab("chat", basePath)}?session=${encodeURIComponent(entry.sessionKey)}`
      : null;
  const status = runStatusLabel(entry.status ?? "unknown");
  const delivery = runDeliveryLabel(entry.deliveryStatus ?? "not-requested");
  const usage = entry.usage;
  const usageSummary =
    usage && typeof usage.total_tokens === "number"
      ? `${usage.total_tokens} tokens`
      : usage && typeof usage.input_tokens === "number" && typeof usage.output_tokens === "number"
        ? `${usage.input_tokens} in / ${usage.output_tokens} out`
        : null;
  const bodySource = entry.summary || entry.error || t("cron.runEntry.noSummary");
  const showErrorInMeta = Boolean(entry.error) && Boolean(entry.summary);
  return html`
    <div class="list-item cron-run-entry">
      <div class="cron-run-entry__header">
        <div class="list-main cron-run-entry__main">
          <div class="list-title cron-run-entry__title">
            ${entry.jobName ?? entry.jobId}
            <span class="muted"> · ${status}</span>
          </div>
          <div class="chip-row" style="margin-top: 4px;">
            <span class="chip">${delivery}</span>
            ${entry.model ? html`<span class="chip">${entry.model}</span>` : nothing}
            ${entry.provider ? html`<span class="chip">${entry.provider}</span>` : nothing}
            ${usageSummary ? html`<span class="chip">${usageSummary}</span>` : nothing}
          </div>
        </div>
        <div class="list-meta cron-run-entry__meta">
          <div>${formatMs(entry.ts)}</div>
          ${typeof entry.runAtMs === "number"
            ? html`<div class="muted">${t("cron.runEntry.runAt")} ${formatMs(entry.runAtMs)}</div>`
            : nothing}
          <div class="muted">${entry.durationMs ?? 0}ms</div>
          ${typeof entry.nextRunAtMs === "number"
            ? html`<div class="muted">${formatRunNextLabel(entry.nextRunAtMs)}</div>`
            : nothing}
          ${chatUrl
            ? html`<div>
                <a
                  class="session-link"
                  href=${chatUrl}
                  @click=${(e: MouseEvent) => {
                    if (
                      e.defaultPrevented ||
                      e.button !== 0 ||
                      e.metaKey ||
                      e.ctrlKey ||
                      e.shiftKey ||
                      e.altKey
                    ) {
                      return;
                    }
                    if (onNavigateToChat && entry.sessionKey) {
                      e.preventDefault();
                      onNavigateToChat(entry.sessionKey);
                    }
                  }}
                  >${t("cron.runEntry.openRunChat")}</a
                >
              </div>`
            : nothing}
          ${showErrorInMeta ? html`<div class="muted">${entry.error}</div>` : nothing}
          ${entry.deliveryError ? html`<div class="muted">${entry.deliveryError}</div>` : nothing}
        </div>
      </div>
      <div class=${`cron-run-entry__body chat-text${isLongRunBody(bodySource) ? " is-long" : ""}`}>
        ${unsafeHTML(toSanitizedMarkdownHtml(bodySource))}
      </div>
      ${isLongRunBody(bodySource)
        ? html`<details class="cron-run-entry__expand">
            <summary>
              <span class="cron-run-entry__expand-more">${t("cron.runEntry.showAll")}</span>
              <span class="cron-run-entry__expand-less">${t("cron.runEntry.showLess")}</span>
            </summary>
          </details>`
        : nothing}
    </div>
  `;
}
