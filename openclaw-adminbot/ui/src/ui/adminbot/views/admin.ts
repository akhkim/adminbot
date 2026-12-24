// oxlint-disable max-lines -- grandfathered at 2224 lines; see docs/adr/0006-deferred-monster-splits.md
// Control UI view renders the AdminBot dashboard.
import { html, nothing } from "lit";
import { ifDefined } from "lit/directives/if-defined.js";
import { live } from "lit/directives/live.js";
import { ref } from "lit/directives/ref.js";
import { repeat } from "lit/directives/repeat.js";
import {
  adminBotIsAlumniMember,
  adminBotMemberTypes,
} from "../../../../../extensions/adminbot/src/contracts/actions.js";
import {
  findDuplicateMembers,
  type MemberDuplicatePair,
} from "../../../../../extensions/adminbot/src/contracts/member-duplicates.js";
import {
  MEMBER_CITY_OPTIONS,
  MEMBER_AFFILIATION_OPTIONS,
} from "../../../../../extensions/adminbot/src/contracts/member-profile-values.js";
import "./interview-invite.ts";
import {
  formatAdminBotMemberRoles,
  formatAdminBotMultiAnswer,
  parseAdminBotMemberRoles,
} from "../../../../../extensions/adminbot/src/contracts/member-roles.js";
import type { MemberRosterFilters } from "../../../../../extensions/adminbot/src/contracts/member-roster.js";
import "./member-guide-status.ts";
import "./conversations.ts";
import "./field-update.ts";
import "./acquaintance-welcome.ts";
import { memberRosterFilterKeys } from "../../../../../extensions/adminbot/src/contracts/member-roster.js";
import {
  adminBotPaperSlotRegistry,
  type AdminBotPaperSlotDefinition,
} from "../../../../../extensions/adminbot/src/contracts/paper-slots.js";
import { t } from "../../../i18n/index.ts";
import { formatRelativeTimestamp } from "../../format.ts";
import { loadSettings } from "../../storage.ts";
import type { MemberProfileUpdate } from "../api/members.ts";
import type { ConferenceRoster, PaperSlotOverviewRow } from "../api/paper-admin.ts";
import type { PaperSlotRow } from "../api/papers.ts";
import { loadStoredMemberSession, resolveAdminBotBaseUrl } from "../auth/session.ts";
import type { AdminBotEmailReviewResolution, MemberNudgeChannel } from "../auth/session.ts";
import {
  type BlockerRow,
  blockerAgeDays,
  openBlockers,
  recoverBlockerInput,
  resolveBlockerInput,
  resolvedBlockers,
} from "../blockers.ts";
import type {
  AdminBotActionProposal,
  AdminBotDashboardData,
  AdminBotLabMember,
  AdminBotMemberListState,
  AdminBotMemberNudgeState,
  AdminBotPaperRecord,
  AdminBotPaperSaveInput,
  AdminBotPaperStep,
  AdminBotSensitiveInfoRecord,
  AdminBotReimbursementClaimantRoute,
  AdminBotReimbursementState,
  AdminBotSettings,
  AdminBotStandingMeetingsState,
  AdminBotVenueSource,
} from "../controllers/admin.ts";
import type { AdminBotLabMemberSaveInput } from "../controllers/members.ts";
import {
  EMPTY_RECENT_EDITS,
  recentEditsKey,
  type RecentEditsState,
} from "../controllers/recent-edits.ts";
import type { AdminBotSettingsSaveInput } from "../controllers/workspace.ts";
import { renderAvailabilitySchedule } from "../data/availability.js";
import { noteField, parseMemberNotes } from "../data/member-notes.ts";
import { renderDateControl } from "../date-control.ts";
import { type AdminBotFilterBar, type FilterBarField, filterOptions } from "../filter-bar.ts";
import { saveMemberInBackground, waitForMemberSave } from "../member-autosave.ts";
import { PROFILE_FIELDS, type ProfileField } from "../member-fields.ts";
import { takeMemberSearchSeed } from "../member-search-seed.ts";
import { renderMonthDayControl } from "../month-day-control.ts";
import { multiSelectOptionsFor, renderMultiSelectField } from "../multi-select-field.ts";
import { notifyFields, nudgeSaveInput } from "../nudge-alerts.ts";
import {
  daysUntil,
  effectiveVenueTargets,
  openPreRegistrationVenues,
  venueTargetMatches,
  type PreRegistrationVenue,
  type VenueTarget,
} from "../venue-targets.ts";
import {
  memberFacetLabels,
  memberFacets,
  memberJoinedMonth,
  normalizeMemberLists,
} from "./admin.member-filters.ts";
import { renderMemberBadgeSymbols } from "./badge-symbols.ts";
import type { InterviewInvite } from "./interview-invite.ts";
import {
  MEMBER_REQUEST_POPOVER_ID,
  type MemberRequestsProps,
  renderMemberRequestForm,
  renderMemberRequests,
} from "./member-requests.ts";
import { renderRecentEditsBody } from "./recent-edits.ts";

export type BlockerSort = "stage" | "age" | "paper";

/**
 * How the pre-registration board is ordered.
 *
 * `readiness` is the board's original and still its default, because the sheet it replaces ranks
 * "from most ready" and the top of that list answers "what is actually going in". The other three
 * exist because that is only one of the questions asked of this table: `deadline` is what to worry
 * about first, `title` is how you find one paper you already know the name of, and `editLink` puts
 * the rows with no Overleaf edit link at the top -- which is the gap that makes a pre-registration
 * unusable to the admins reading it, and the one thing on this board that is nobody's job until
 * somebody looks.
 */
export type PreregSort = "readiness" | "deadline" | "title" | "editLink" | "viewLink";
import { isAdminPrivilegeLevel } from "../access.ts";
import { adminQueueTotal, type PagedAdminQueue } from "../controllers/admin-queues.ts";
import { paperSteps, stepLabels } from "../data/paper-steps.ts";
import {
  PAPER_GRID_THRESHOLD,
  clearSavedEdits,
  diffForHistory,
  emptyPaperGridState,
  recordHistory,
  renderPaperGrid,
  unsentSlotEdits,
  type PaperGridState,
} from "../paper-grid.ts";
import { onViewSessionReset } from "../view-session-reset.ts";
import { renderAdminBotEmailReview } from "./email-review.ts";
import { renderNudges } from "./nudge-board.ts";
import { renderPageViews, viewFromHash } from "./page-views.ts";
import { renderPaperNudge, type PaperNudgeProps } from "./paper-nudge.ts";
import {
  EMPTY_PAPER_OVERVIEW_FILTER,
  paperOverviewRows,
  renderPaperOverviewTable,
  type PaperOverviewFilter,
} from "./paper-overview.ts";
import { renderQueueMore } from "./queue-more.ts";
import { renderAdminBotReimbursements } from "./reimbursements.ts";

export type AdminBotProps = {
  panel: AdminBotPanel;
  /**
   * What each paper still owes, computed by the service from `paper_slots`.
   *
   * Passed in rather than derived here so this view and the nudge batches answer "what is next"
   * from the same table. Absent while the tab is still loading, which renders as empty.
   */
  paperSlotOverview?: PaperSlotOverviewRow[];
  /**
   * The evidence rows the host has loaded, and the two calls that fill and write them.
   *
   * Active Papers draws the same sheet as My Projects & Papers, so it needs the same wiring:
   * without these the evidence band is offered but inert, which is the one thing the sheet must
   * never be. See `renderPaperGrid`.
   */
  paperCycles?: Record<string, { slots: PaperSlotRow[] }>;
  onLoadSlots?: (paperId: string) => void;
  onSaveSlot?: (
    paperId: string,
    slot: string,
    input: {
      url?: string;
      value_text?: string;
      value_note?: string;
      done?: boolean;
    },
  ) => void;
  /** Venue id the pre-registration table is filtered to; empty shows every upcoming venue. */
  venueFilter?: string;
  /** Which column the pre-registration board is sorted by. Defaults to `readiness`. */
  preregSort?: PreregSort;
  onPreregSort?: (key: PreregSort) => void;
  /** Flips whichever ordering `preregSort` names. See preregOrdering. */
  preregSortReversed?: boolean;
  onPreregSortReversed?: (value: boolean) => void;
  /**
   * Lowest confidence a paper's best target may carry and still appear, as a percentage.
   *
   * 0 shows everything, which is the default. The point of raising it is that a board listing
   * every 10% maybe alongside the things actually being written reads as a longer to-do list than
   * the lab has -- "what is really going in" is a question about the top of this range.
   */
  preregMinConfidence?: number;
  onPreregMinConfidence?: (value: number) => void;
  /** Show only rows with no Overleaf edit link -- the rows an admin has to chase. */
  preregMissingEdit?: boolean;
  onPreregMissingEdit?: (value: boolean) => void;
  /** Active Papers' own filter. Lives on app state so it survives a re-render, like the others. */
  paperFilter?: PaperOverviewFilter;
  onPaperFilter?: (filter: PaperOverviewFilter) => void;
  /** Opens one paper: its project page, or the head professor's review. */
  onOpenPaperCard?: (paperId: string) => void;
  /** The lab-wide author nudge. Absent outside admin mode, which draws no nudge at all. */
  paperNudge?: PaperNudgeProps;
  /** Redraw after local-only state changes, such as opening the bulk sheet. */
  onRerender?: () => void;
  /**
   * Per-member edit history, keyed the way the profile panel keys it.
   *
   * The roster is where an admin asks "who has been in this person's record" -- the profile page
   * answers it for the member themselves, and reaching it as an admin otherwise means viewing as
   * them, which is a heavier act than reading a log. Same rows, same route: the service already
   * lets an admin read anyone's.
   */
  recentEdits?: Record<string, RecentEditsState>;
  onLoadRecentEdits?: (subject: "member" | "paper", id: string) => void;
  onVenueFilter?: (venueId: string) => void;
  mode?: "admin" | "general";
  /** Which column the reported-blocker list is sorted by. */
  blockerSort?: BlockerSort;
  onBlockerSort?: (key: BlockerSort) => void;
  // Roster id of the signed-in member, so their own row sorts first and gets a
  // self-edit affordance. Null in break-glass gateway-token-only access, where no
  // member is signed in and therefore no row is "mine".
  signedInMemberId?: string | null;
  connected: boolean;
  loading: boolean;
  error: string | null;
  data: AdminBotDashboardData;
  /** The member editor's Meetings checkboxes; absent outside the Lab Members panel. */
  standingMeetings?: AdminBotStandingMeetingsState;
  onboardingSlackChannels?: {
    channels: readonly string[] | null;
    loading: boolean;
    error: string | null;
  };
  onLoadOnboardingSlackChannels?: () => void;
  /**
   * Requests to add somebody to the roster, and the calls that file and decide them. Absent
   * outside the Lab Members panel and for a visitor with no member session, who can do neither.
   */
  memberRequests?: Omit<MemberRequestsProps, "isAdmin">;
  /** Server-filtered roster page; absent for standalone/gateway views with local data. */
  memberList?: AdminBotMemberListState;
  onMemberListChange?: (filters: MemberRosterFilters, offset: number) => void;
  rosterLoadedAt?: number | null;
  duplicatePairs?: MemberDuplicatePair<AdminBotLabMember>[] | null; // service pairs; null: reading
  rosterLoading?: boolean;
  rosterError?: string | null;
  onLoadFullRoster?: () => void;
  busyActionId: string | null;
  notice: { kind: "success" | "error"; text: string } | null;
  /** A page filter drawn at the left of the actions row, so filter and actions share one toolbar. */
  actionsLead?: unknown;
  onRefresh: () => void;
  onApprove: (proposal: AdminBotActionProposal) => void;
  onRemove: (proposal: AdminBotActionProposal) => void;
  /** Pending-action ids ticked for a bulk clear, and the handlers that maintain that set. */
  selectedActionIds: string[];
  bulkActionBusy: boolean;
  onToggleActionSelected: (proposalId: string) => void;
  onSetSelectedActions: (proposalIds: string[]) => void;
  onRemoveSelectedActions: () => void;
  /** Reads the next page of a paged queue; absent where the queues are not paged (the gateway). */
  onLoadMoreQueue?: (queue: PagedAdminQueue) => void;
  onExecute: (proposal: AdminBotActionProposal) => void;
  onResolveEmailReview: (messageId: string, resolution: AdminBotEmailReviewResolution) => void;
  // `options.onboard` is the Add-member form's tick: save the record, then put them through
  // onboarding. Absent on every other caller, which is what keeps an edit from re-mailing anyone.
  onSaveMember: (
    member: AdminBotLabMemberSaveInput,
    options?: {
      onboard?: boolean;
      background?: boolean;
      create?: boolean;
      slackChannels?: string[];
    },
  ) => unknown;
  /**
   * Folds one roster record into another. Absent for a caller that cannot merge (anything but a
   * signed-in admin), which is what takes the panel off the page rather than a disabled button.
   */
  onMergeMembers?: (survivorId: string, duplicateId: string) => void;
  /** Re-key one member under a new id. Admin mode only; absent hides the Change ID button. */
  onRenameMember?: (memberId: string, newId: string) => void;
  /**
   * Move one member's sign-in email. Admin mode only; absent hides the button. The service refuses
   * the caller's own account and the head professor's, so the button can show for every row.
   */
  onChangeMemberEmail?: (memberId: string, newEmail: string) => void;
  /**
   * Delete one roster row outright. Admin mode only, and absent means the affordance is not
   * rendered at all rather than rendered disabled -- a delete button that cannot delete is a
   * question the page cannot answer.
   */
  onDeleteMember?: (member: AdminBotLabMember) => void;
  /** Preview (`dryRun`) or run the address-less purge. */
  onPurgeMembersWithoutEmail?: (dryRun: boolean) => void;
  onSaveOwnProfile: (memberId: string, fields: MemberProfileUpdate) => void;
  // Reopens the post-login onboarding welcome screen on demand. Omitted (or a no-op) when the
  // signed-in member has no onboarding checklist to show.
  onShowOnboardingWelcome?: () => void;
  /**
   * Open a session that sees the lab as this member. Absent for anyone who cannot -- so the button
   * is off the page rather than on it and refused, the same rule onDeleteMember follows.
   *
   * Passed as a callback rather than driven from `mode === "admin"` here because the host also
   * knows whether a swap is already in flight, and whether this session is *itself* a view (which
   * cannot open another).
   */
  onViewAsMember?: (member: AdminBotLabMember) => void;
  onSavePaper: (paper: AdminBotPaperSaveInput) => void;
  onDeletePaper: (paper: AdminBotPaperRecord) => void;
  onSaveSettings: (settings: AdminBotSettingsSaveInput) => void;
  onSaveSensitiveInfo: (markdown: string) => void;
  reimbursement: AdminBotReimbursementState;
  onReimbursementMessage: (message: string, files: File[]) => void;
  onGenerateReimbursement: () => void;
  onResetReimbursement: () => void;
  onReimbursementFunderChange: (
    funder: import("../../../../../extensions/adminbot/src/contracts/reimbursement-rules.js").AdminBotReimbursementFunder,
  ) => void;
  onSubmitReimbursement: (route?: AdminBotReimbursementClaimantRoute) => void;
  memberNudge: AdminBotMemberNudgeState;
  onNudgeChannelChange: (channel: MemberNudgeChannel) => void;
  onNudgeMessageChange: (message: string) => void;
  onNudgeSubjectChange: (subject: string) => void;
  onNudgeToggleRecipient: (memberId: string) => void;
  onNudgeSetRecipients: (memberIds: string[]) => void;
  onSendNudge: () => void;
};

export type AdminBotPanel =
  | "actions"
  | "reimbursements"
  | "settings"
  | "members"
  | "papers"
  | "announcements";

const privilegeLabels: Record<string, string> = {
  external_collaborator: "External Collaborator",
  trial: "Trial",
  member: "Member",
  admin: "Admin",
};

const memberStatusOptions: Array<{ value: string; label: string }> = [
  { value: "active", label: "Full time" },
  { value: "part_time", label: "Part-time" },
  { value: "on_leave", label: "On leave" },
  { value: "external", label: "External" },
  { value: "alumni", label: "Alumni" },
];

/**
 * The status the roster shows, filters on and preselects in the edit form.
 *
 * The importers write the spreadsheet's Member Type and never `status`, so nearly every alumnus has
 * `member_type: "alumni"` and no status at all. Defaulting a missing status to "active" therefore
 * listed all of them as Full time -- and the edit form preselected "active", so saving one wrote
 * that back. Either field saying alumni is enough, as it is for `adminBotIsAlumniMember` server-side.
 */
function memberDisplayStatus(member: AdminBotLabMember): string {
  return adminBotIsAlumniMember(member) ? "alumni" : (member.status ?? "active");
}

function friendly(value: string | undefined | null): string {
  if (!value) {
    return "n/a";
  }
  return value
    .split(/[._-]+/u)
    .filter(Boolean)
    .map((part) => `${part.slice(0, 1).toUpperCase()}${part.slice(1)}`)
    .join(" ");
}

function formatTime(value: string | undefined | null): string {
  if (!value) {
    return "n/a";
  }
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? formatRelativeTimestamp(ms) : value;
}
function paperConference(paper: AdminBotPaperRecord): string {
  const artifacts = paper.artifacts ?? {};
  const conference =
    artifacts.conference ??
    artifacts.conference_name ??
    artifacts.venue ??
    artifacts.target_venue ??
    noteField(paper.notes, "Conference") ??
    noteField(paper.notes, "Venue");
  return conference?.trim() || "Unspecified";
}

// One figure in the Lab Overview's hairline row. A zero is left out rather than drawn: the row
// names what is there, and an empty lab says nothing at all.
function renderMetric(label: string, value: number) {
  if (value <= 0) {
    return nothing;
  }
  return html`<div class="adminbot-metric">
    <span class="adminbot-metric__value ab-num">${value}</span>
    <span class="adminbot-metric__label">${label}</span>
  </div>`;
}

function getFormValue(formData: FormData, key: string): string {
  const raw = formData.get(key);
  return typeof raw === "string" ? raw.trim() : "";
}

/**
 * Every registry field the form carries, in the wire shape the service already validates.
 *
 * One loop rather than a per-field line, which is what stops this from drifting away from the
 * form again: a field added to the registry is rendered, read and saved without touching this
 * function. `list` splits on commas, `numeric` is dropped unless it parses, and a blank answer is
 * omitted rather than sent as "" -- the service treats an absent key as "leave it alone" and an
 * empty string as "clear it", and a roster editor that clears every field the admin did not fill
 * in would wipe half a record on every save.
 */
export function collectRegistryFields(data: FormData): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  for (const field of PROFILE_FIELDS) {
    if (field.type === "multi_dropdown") {
      // Read before the blank check below, and with getAll rather than get: several boxes share
      // one name, so `get` would keep only the first answer. An empty result is still skipped --
      // an admin who touched nothing must not clear the roles already on the record.
      const picked = data.getAll(field.key).map((entry) => String(entry));
      const answer =
        field.key === "role"
          ? formatAdminBotMemberRoles(picked)
          : formatAdminBotMultiAnswer(picked, field.options ?? []);
      if (answer) {
        patch[field.key] = answer;
      }
      continue;
    }
    const raw = getFormValue(data, field.key).trim();
    if (!raw) {
      continue;
    }
    if (field.type === "list") {
      const values = raw
        .split(",")
        .map((value) => value.trim())
        .filter(Boolean);
      if (values.length) {
        patch[field.key] = values;
      }
      continue;
    }
    if (field.type === "numeric") {
      const parsed = Number(raw);
      if (Number.isFinite(parsed)) {
        patch[field.key] = parsed;
      }
      continue;
    }
    patch[field.key] = raw;
  }
  return patch;
}

async function submitMemberForm(event: Event, props: AdminBotProps): Promise<void> {
  event.preventDefault();
  const form = event.currentTarget;
  if (!(form instanceof HTMLFormElement)) {
    return;
  }
  const pending = memberAutosaveTimers.get(form);
  if (pending !== undefined) {
    clearTimeout(pending);
    memberAutosaveTimers.delete(form);
  }
  const pendingWrite = waitForMemberSave(form);
  if (pendingWrite) await pendingWrite;
  const creating = form.closest("#adminbot-add-member") !== null;
  // A second press while the first add is still running would create the person twice.
  if (creating && addingMember) return;
  const saved = saveMemberForm(form, props);
  if (saved === false) {
    return;
  }
  if (saved instanceof Promise) {
    if (creating) {
      addingMember = true;
      props.onRerender?.();
    }
    let outcome: unknown;
    try {
      outcome = await saved;
    } finally {
      if (creating) {
        addingMember = false;
        props.onRerender?.();
      }
    }
    if (outcome === false) return;
  }
  form.closest<HTMLElement>("[popover]")?.hidePopover();
  // The next person starts from an empty form, not from the one just added.
  if (creating) form.reset();
}

/**
 * True while an Add-member save is in flight.
 *
 * Creating a member is not one write: the service applies the Member type (access, sheet, rooms,
 * meetings) inside the same request and the onboarding email follows it, which the audit log puts
 * at 25-90 seconds end to end. The popover closes only once that has succeeded, so for that whole
 * time it used to sit there looking exactly as it did before the press -- read as "it never
 * closes", and an open invitation to press again. Module state for the same reason
 * `memberAutosaveTimers` is: it is about this browser's session with the form, not the roster.
 */
let addingMember = false;

/**
 * Roster rows whose edit popover has been opened, and whose form is therefore built.
 *
 * The members sheet draws a popover per row, and each one holds a ~19-field form. For 77 people
 * that was 14,507 nodes of editor -- four fifths of the panel -- built on every render for forms
 * nobody had asked to see. This defers that work to the first click on a row's Edit button.
 *
 * Deliberately *defer*, not mount-and-unmount: an id is never removed. Once a row's form exists it
 * stays, so everything about it after the first open is exactly as it was before this -- the same
 * markup, the same prefilled values, a half-typed draft still sitting there when the popover is
 * reopened, and `memberAutosaveTimers` still keyed on a form that is still in the tree. A version
 * that rendered only the *open* row would be smaller again and would silently change all of that.
 *
 * Module state rather than a prop for the same reason `memberAutosaveTimers` is: it is a fact
 * about this browser's session with the sheet, not about the roster, and nothing outside this file
 * needs to read it. The set survives panel remounts, which only means a row opened earlier is
 * still cheap to open again.
 */
const openedMemberEditors = new Set<string>();

/** Note that a row's editor has been asked for, and repaint so the form is there when it opens. */
function openMemberEditor(memberId: string, props: AdminBotProps): void {
  if (openedMemberEditors.has(memberId)) {
    return;
  }
  openedMemberEditors.add(memberId);
  // The popover itself is opened natively by `popovertarget` on the same click, synchronously.
  // This repaint lands in the microtask before the browser paints, so the form is in place by the
  // time anything is shown -- the same ordering the recent-edits popover already relies on.
  props.onRerender?.();
}

// Debounced autosave for the edit-member popover: every change lands on the record without the
// Save button. Keyed per form so two open popovers never flush each other, and deliberately not
// wired to the add-member form — autosaving there would create a member from a half-typed id.
const memberAutosaveTimers = new Map<HTMLFormElement, ReturnType<typeof setTimeout>>();

function queueMemberAutosave(event: Event, props: AdminBotProps): void {
  const form = event.currentTarget;
  if (!(form instanceof HTMLFormElement)) {
    return;
  }
  // Ticking Member type or Meetings is not a keystroke to save: see saveMemberForm.
  if (event.target instanceof Element && event.target.closest("[data-no-autosave]")) {
    return;
  }
  const pending = memberAutosaveTimers.get(form);
  if (pending !== undefined) {
    clearTimeout(pending);
  }
  memberAutosaveTimers.set(
    form,
    setTimeout(() => {
      memberAutosaveTimers.delete(form);
      saveMemberInBackground(form, () => saveMemberForm(form, props, { explicit: false }));
    }, 800),
  );
}

/**
 * Read the member form and hand it to onSaveMember. Only the id is structurally required — it is
 * the upsert key. Everything else may be blank: the service treats an omitted name as "keep the
 * stored one" on an existing record, and a blank registry field (calendar email included) is
 * simply left out of the patch, so an incomplete record saves as-is instead of being held
 * hostage by its empty fields.
 */
function saveMemberForm(
  form: HTMLFormElement,
  props: AdminBotProps,
  // Autosave leaves Member type and Meetings out: they move access, rooms and calendars, so they
  // land only when the admin presses Save -- never on a half-ticked set of boxes.
  { explicit }: { explicit: boolean } = { explicit: true },
): boolean | Promise<unknown> {
  const data = new FormData(form);
  const id = getFormValue(data, "id");
  const name = getFormValue(data, "name");
  const creating = form.closest("#adminbot-add-member") !== null;
  if (!id && !creating) return false;
  if (creating && !name) return false;
  // notes is free prose. Each fact that used to be encoded into it as a "Label: value" line now
  // has a column and a registry field of its own, so writing them back here would recreate the
  // two-sources-of-truth problem migrateMemberNotesToFields exists to end.
  const notes = getFormValue(data, "notes").trim();
  // An existing record's email is left out of the payload entirely, not just made readonly on the
  // control: it is the member's login identity, and a form that can rewrite it can lock someone out
  // of the account they sign in with. Creation still sets it -- that is the only moment it is a
  // question rather than an established fact.
  const emailInput = form.elements.namedItem("email");
  const emailEditable = emailInput instanceof HTMLInputElement && !emailInput.readOnly;
  const saved = props.onSaveMember(
    {
      id,
      ...(name ? { name } : {}),
      ...(emailEditable && getFormValue(data, "email")
        ? { email: getFormValue(data, "email") }
        : {}),
      ...(getFormValue(data, "slackUserId")
        ? { slackUserId: getFormValue(data, "slackUserId") }
        : {}),
      ...(getFormValue(data, "status")
        ? {
            status: getFormValue(data, "status") as AdminBotLabMemberSaveInput["status"],
          }
        : {}),
      // Checkboxes now: every ticked token, in the order the vocabulary offers them.
      ...(explicit && data.getAll("memberType").length > 0
        ? {
            memberType: data
              .getAll("memberType")
              .map((value) => String(value).trim())
              .filter(Boolean)
              .join(", "),
          }
        : {}),
      ...(explicit && data.has("meetingsLoaded")
        ? { meetings: data.getAll("meetings").map((value) => String(value)) }
        : {}),
      // A checkbox submits nothing when it is clear, so its absence is the "off" answer rather than
      // a field the form did not ask about -- which is what lets this editor take somebody off the
      // list, not just put them on it.
      receivesNudges: data.has("receivesNudges"),
      profile: collectRegistryFields(data),
      ...(notes ? { notes } : {}),
    },
    // Only the Add-member form carries this box, so an edit never re-onboards anybody: a checkbox
    // that is not in the form submits nothing, which is the "no" answer here.
    {
      onboard: data.has("startOnboarding"),
      ...(!explicit ? { background: true } : {}),
      ...(creating
        ? {
            create: true,
            slackChannels: data
              .getAll("slackChannels")
              .map(String)
              .map((channel) => channel.trim())
              .filter(Boolean),
          }
        : {}),
    },
  );
  return saved instanceof Promise ? saved : saved !== false;
}

/**
 * A member's own edits from this row's popover, in the service's wire shape.
 *
 * Same registry and same reader as the admin editor above -- only the field list differs, and it
 * differs by one rule: `adminOnly` fields are not rendered here and so cannot be sent. Governance
 * fields (id, email, privilege_level, status) are absent by construction rather than hidden, and
 * the service re-checks every key against SELF_PROFILE_EDITABLE_FIELDS regardless: this is the
 * form, never the permission.
 */
function collectSelfProfileFields(form: HTMLFormElement): MemberProfileUpdate {
  const data = new FormData(form);
  const notes = getFormValue(data, "notes").trim();
  return {
    ...collectRegistryFields(data),
    notes,
  } as MemberProfileUpdate;
}

function submitSelfProfileForm(event: Event, memberId: string, props: AdminBotProps): void {
  event.preventDefault();
  const form = event.currentTarget;
  if (!(form instanceof HTMLFormElement)) {
    return;
  }
  props.onSaveOwnProfile(memberId, collectSelfProfileFields(form));
  form.closest<HTMLElement>("[popover]")?.hidePopover();
}

function submitPaperForm(event: Event, props: AdminBotProps): void {
  event.preventDefault();
  const form = event.currentTarget;
  if (!(form instanceof HTMLFormElement)) {
    return;
  }
  const data = new FormData(form);
  const id = getFormValue(data, "id");
  const title = getFormValue(data, "title");
  const authors = getFormValue(data, "authors")
    .split(",")
    .map((author) => author.trim())
    .filter(Boolean);
  const currentStep = getFormValue(data, "currentStep") as AdminBotPaperStep;
  if (!id || !title || authors.length === 0 || !paperSteps.includes(currentStep)) {
    return;
  }
  props.onSavePaper({
    id,
    title,
    authors,
    currentStep,
    ...(getFormValue(data, "overleafEditUrl")
      ? { overleafEditUrl: getFormValue(data, "overleafEditUrl") }
      : {}),
    ...(getFormValue(data, "googleDrivePdfUrl")
      ? { googleDrivePdfUrl: getFormValue(data, "googleDrivePdfUrl") }
      : {}),
    ...(getFormValue(data, "conference") ? { conference: getFormValue(data, "conference") } : {}),
    ...(getFormValue(data, "topic") ? { topic: getFormValue(data, "topic") } : {}),
    ...(getFormValue(data, "reminderStatus")
      ? {
          reminderStatus: getFormValue(
            data,
            "reminderStatus",
          ) as AdminBotPaperSaveInput["reminderStatus"],
        }
      : {}),
  });
  form.reset();
  form.closest<HTMLElement>("[popover]")?.hidePopover();
}

/** The stored venue list as the lines an admin edits. */
function formatVenueSources(sources: AdminBotVenueSource[] | undefined): string {
  return (sources ?? []).map((source) => `${source.id} | ${source.label}`).join("\n");
}

/**
 * Those lines back into a venue list.
 *
 * A line with no separator is taken as an id that is also its own label, because the OpenReview id
 * is the part that has to be exact and the label is only what a member reads. Blank lines are
 * dropped rather than rejected: they are how anyone edits a list like this.
 */
export function parseVenueSources(text: string): AdminBotVenueSource[] {
  return text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [id, ...rest] = line.split("|");
      const trimmedId = (id ?? "").trim();
      const label = rest.join("|").trim();
      return { id: trimmedId, label: label || trimmedId };
    })
    .filter((source) => source.id.length > 0);
}

function submitVenueSourcesForm(event: Event, props: AdminBotProps): void {
  event.preventDefault();
  const form = event.currentTarget;
  if (!(form instanceof HTMLFormElement)) {
    return;
  }
  props.onSaveSettings({
    venue_sources: parseVenueSources(getFormValue(new FormData(form), "venueSources") ?? ""),
  });
}

function submitSettingsForm(event: Event, props: AdminBotProps): void {
  event.preventDefault();
  const form = event.currentTarget;
  if (!(form instanceof HTMLFormElement)) {
    return;
  }
  const data = new FormData(form);
  const escalation = Number(getFormValue(data, "paperEscalationBusinessDays") || "0");
  // Zero is a meaningful value here -- it lists every recording -- so an empty field falls back to
  // the stored setting rather than being read as "show everything".
  const meetingFloorText = getFormValue(data, "meetingMinimumMinutes");
  const meetingFloor = Number(meetingFloorText);
  const inactivityDays = Number(getFormValue(data, "publicChannelInactivityDays") || "0");
  props.onSaveSettings({
    ...(Number.isInteger(escalation) && escalation > 0
      ? { paper_escalation_business_days: escalation }
      : {}),
    ...(meetingFloorText && Number.isInteger(meetingFloor) && meetingFloor >= 0
      ? { meeting_minimum_minutes: meetingFloor }
      : {}),
    head_professor_member_id: getFormValue(data, "headProfessorMemberId"),
    lab_manager_member_id: getFormValue(data, "labManagerMemberId"),
    head_professor_whatsapp: getFormValue(data, "headProfessorWhatsapp"),
    applicant_sheet_id: getFormValue(data, "applicantSheetId"),
    applicant_last_reviewed_at: getFormValue(data, "applicantLastReviewedAt"),
    activeness_enabled: data.get("activenessEnabled") === "on",
    one_on_one_folder_check_enabled: data.get("oneOnOneFolderCheckEnabled") === "on",
    ra_list_intake_enabled: data.get("raListIntakeEnabled") === "on",
    ra_list_comment_replies_enabled: data.get("raListCommentRepliesEnabled") === "on",
    ra_list_resolve_comments: data.get("raListResolveComments") === "on",
    activeness_exempt_member_ids: getFormValue(data, "activenessExemptIds")
      .split(/[\s,]+/u)
      .filter(Boolean),
    public_channel_inactivity_enabled: data.get("publicChannelInactivityEnabled") === "on",
    ...(Number.isInteger(inactivityDays) && inactivityDays > 0
      ? { public_channel_inactivity_days: inactivityDays }
      : {}),
    public_channel_inactivity_exempt_channels: getFormValue(data, "publicChannelInactivityExempt")
      .split(/[\s,]+/u)
      .filter(Boolean),
  });
}

function submitSensitiveInfoForm(event: Event, props: AdminBotProps): void {
  event.preventDefault();
  const form = event.currentTarget;
  if (!(form instanceof HTMLFormElement) || props.data.sensitiveInfo === undefined) {
    return;
  }
  const data = new FormData(form);
  const markdown = getFormValue(data, "markdown");
  if (!markdown) {
    return;
  }
  props.onSaveSensitiveInfo(markdown.endsWith("\n") ? markdown : `${markdown}\n`);
}

function renderSettings(
  props: AdminBotProps,
  settings: AdminBotSettings | null,
  sensitiveInfo: AdminBotSensitiveInfoRecord | null | undefined,
) {
  if (!settings) {
    return html`<div class="muted">Settings have not loaded yet.</div>`;
  }
  return html`
    <div class="adminbot-editor-grid">
      <article class="adminbot-editor-card">
        <div class="card-title">Policy defaults</div>
        <div class="card-sub">Edit the roster and reminder defaults AdminBot applies.</div>
        <form class="adminbot-form" @submit=${(event: Event) => submitSettingsForm(event, props)}>
          <div class="form-grid adminbot-form__grid">
            <label class="adminbot-form__field">
              <span>Paper escalation business days</span>
              <input
                name="paperEscalationBusinessDays"
                type="number"
                min="1"
                step="1"
                .value=${String(settings.paper_escalation_business_days)}
              />
            </label>
            <label class="adminbot-form__field">
              <span>List recordings longer than (minutes)</span>
              <input
                name="meetingMinimumMinutes"
                type="number"
                min="0"
                step="1"
                .value=${String(settings.meeting_minimum_minutes ?? 10)}
              />
            </label>
            <label class="adminbot-form__field">
              <span>Head professor member id</span>
              <input
                name="headProfessorMemberId"
                .value=${settings.head_professor_member_id ?? ""}
              />
            </label>
            <label class="adminbot-form__field">
              <span>Head professor WhatsApp</span>
              <input
                name="headProfessorWhatsapp"
                .value=${settings.head_professor_whatsapp ?? ""}
              />
            </label>
            <label class="adminbot-form__field">
              <span>Lab manager member id</span>
              <input name="labManagerMemberId" .value=${settings.lab_manager_member_id ?? ""} />
            </label>
            <label class="adminbot-form__field">
              <span>Applicant response sheet id</span>
              <input name="applicantSheetId" .value=${settings.applicant_sheet_id ?? ""} />
            </label>
            <label class="adminbot-form__field">
              <span>Applicants last reviewed at</span>
              <input
                name="applicantLastReviewedAt"
                placeholder="2026-07-24T00:00:00.000Z"
                .value=${settings.applicant_last_reviewed_at ?? ""}
              />
            </label>
            <label class="adminbot-form__field">
              <span>Onboard and offboard from the RA List (each one still needs an admin's approval)</span>
              <input
                name="raListIntakeEnabled"
                type="checkbox"
                .checked=${settings.ra_list_intake_enabled === true}
              />
            </label>
            <label class="adminbot-form__field">
              <span>Reply on the RA List comment when it is done or failed</span>
              <input
                name="raListCommentRepliesEnabled"
                type="checkbox"
                .checked=${settings.ra_list_comment_replies_enabled === true}
              />
            </label>
            <label class="adminbot-form__field">
              <span>Resolve that comment once it is done</span>
              <input
                name="raListResolveComments"
                type="checkbox"
                .checked=${settings.ra_list_resolve_comments === true}
              />
            </label>
            <label class="adminbot-form__field">
              <span>Activeness sweep enabled</span>
              <input
                name="activenessEnabled"
                type="checkbox"
                .checked=${settings.activeness_enabled === true}
              />
            </label>
            <label class="adminbot-form__field">
              <span>1:1 folder check enabled</span>
              <input
                name="oneOnOneFolderCheckEnabled"
                type="checkbox"
                .checked=${settings.one_on_one_folder_check_enabled === true}
              />
            </label>
            <label class="adminbot-form__field">
              <span>Exempt from the activeness sweep (member ids, comma separated)</span>
              <input
                name="activenessExemptIds"
                .value=${(settings.activeness_exempt_member_ids ?? []).join(", ")}
              />
            </label>
            <label class="adminbot-form__field">
              <span>Remove quiet members from public channels</span>
              <input
                name="publicChannelInactivityEnabled"
                type="checkbox"
                .checked=${settings.public_channel_inactivity_enabled === true}
              />
            </label>
            <label class="adminbot-form__field">
              <span>Days without a message before removal</span>
              <input
                name="publicChannelInactivityDays"
                type="number"
                min="7"
                max="365"
                .value=${String(settings.public_channel_inactivity_days ?? 35)}
              />
            </label>
            <label class="adminbot-form__field">
              <span>Public channels never cleaned (names, comma separated)</span>
              <input
                name="publicChannelInactivityExempt"
                .value=${(settings.public_channel_inactivity_exempt_channels ?? []).join(", ")}
              />
            </label>
          </div>
          <div class="adminbot-form__actions">
            <button class="btn btn--sm primary" type="submit">Save settings</button>
          </div>
        </form>
        <div class="adminbot-kv">
          <div>
            <span>Updated</span>
            <strong>${formatTime(settings.updated_at)}</strong>
          </div>
        </div>
      </article>

      <article class="adminbot-editor-card">
        <div class="card-title">Searchable conferences</div>
        <div class="card-sub">
          The conferences members can search on Find Interesting Papers, in the order they appear.
          One per line as
          <code>OpenReview venue id | label</code>. After changing this, rebuild the index from the
          Cron tab — a conference added here has no papers until then.
        </div>
        <form
          class="adminbot-form"
          @submit=${(event: Event) => submitVenueSourcesForm(event, props)}
        >
          <label class="adminbot-form__field">
            <span>Venues</span>
            <textarea
              name="venueSources"
              rows="5"
              spellcheck="false"
              data-testid="settings-venue-sources"
              placeholder="ICLR.cc/2025/Conference | ICLR 2025"
              .value=${formatVenueSources(settings.venue_sources)}
            ></textarea>
          </label>
          <div class="adminbot-form__actions">
            <button class="btn btn--sm primary" type="submit">Save conferences</button>
          </div>
        </form>
      </article>

      <article class="adminbot-editor-card">
        <div class="card-title">Sensitive information markdown</div>
        <div class="card-sub">
          Edit the privacy guidance AdminBot uses for default private routing.
        </div>
        <form
          class="adminbot-form"
          @submit=${(event: Event) => submitSensitiveInfoForm(event, props)}
        >
          <label class="adminbot-form__field">
            <span>Markdown</span>
            <textarea name="markdown" rows="18">${sensitiveInfo?.markdown ?? ""}</textarea>
          </label>
          <div class="adminbot-form__actions">
            <button class="btn btn--sm primary" type="submit">Save markdown</button>
          </div>
        </form>
        <div class="adminbot-kv">
          <div>
            <span>File</span>
            <strong>${sensitiveInfo?.path ?? "Stored by AdminBot service"}</strong>
          </div>
        </div>
      </article>
    </div>
  `;
}

/**
 * A proposal's summary, split for a row: a short title and the reason behind it.
 *
 * The service writes one string, often "Resolve held email from X: dismiss (the classifier's whole
 * paragraph)". Printed whole and bold, that paragraph was the row. The row now shows who and what
 * ("Held email from X: dismiss"), one muted line of the reason, and the rest behind Details.
 */
export function pendingActionHeadline(summary: string): { title: string; reason: string } {
  const text = summary.trim();
  let title = text;
  let reason = "";
  const close = text.at(-1);
  const open = close === ")" ? "(" : close === "]" ? "[" : "";
  if (open) {
    // The reason is the trailing bracket that the summary's own first bracket of that kind opens.
    const start = text.indexOf(open);
    if (start > 0) {
      title = text.slice(0, start).trim();
      reason = text.slice(start + 1, -1).trim();
    }
  }
  const held = /^resolve held email from (.+?):\s*(.+)$/iu.exec(title);
  if (held) {
    title = `Held email from ${held[1]}: ${held[2]}`;
  }
  return { title: title || text, reason };
}

const PENDING_VIEWS = [
  { id: "actions", label: "To approve" },
  { id: "emails", label: "Held emails" },
] as const;
type PendingView = (typeof PENDING_VIEWS)[number]["id"];
let pendingView: PendingView | null = null;

function currentPendingView(props: AdminBotProps): PendingView {
  if (pendingView) {
    return pendingView;
  }
  // With no choice made, open the part that has something in it.
  const fallback: PendingView =
    props.data.proposals.length === 0 && (props.data.emailReviews ?? []).length > 0
      ? "emails"
      : "actions";
  return viewFromHash(PENDING_VIEWS, fallback);
}

function renderPendingPage(props: AdminBotProps) {
  const active = currentPendingView(props);
  const emailTotal = props.data.queuePages?.emailReview?.total ?? props.data.emailReviews?.length;
  return html`
    <div class="adminbot-review-queues pending-actions">
      ${renderPageViews({
        label: "Pending actions",
        testId: "pending-actions-views",
        views: PENDING_VIEWS.map((view) => ({
          id: view.id,
          label: view.label,
          count:
            view.id === "actions" ? adminQueueTotal(props.data, "proposals") : (emailTotal ?? 0),
        })),
        active,
        onSelect: (view) => {
          pendingView = view;
          props.onRerender?.();
        },
      })}
      ${active === "actions"
        ? html`<section class="adminbot-review-queues__actions" data-testid="pending-actions">
            ${renderPendingActions(props)}
          </section>`
        : renderAdminBotEmailReview({
            reviews: props.data.emailReviews ?? [],
            page: props.data.queuePages?.emailReview,
            onMore: more(props, "emailReview"),
            candidates: props.data.emailReviewCandidates ?? [],
            recentResolutions: props.data.emailReviewHistory ?? [],
            busyActionId: props.busyActionId,
            onResolve: props.onResolveEmailReview,
          })}
    </div>
  `;
}

function renderPendingActionRow(
  props: AdminBotProps,
  proposal: AdminBotActionProposal,
  selected: boolean,
) {
  const busy = props.busyActionId === proposal.id;
  const bulkBusy = props.bulkActionBusy;
  const approvals = proposal.approvals.length;
  const required = proposal.approval_requirement.min_approvals;
  const { title, reason } = pendingActionHeadline(proposal.summary);
  return html`
    <article class="adminbot-action pending-action" data-testid=${`pending-action-${proposal.id}`}>
      <label class="adminbot-action__select">
        <input
          type="checkbox"
          aria-label=${`Select ${title}`}
          .checked=${selected}
          ?disabled=${bulkBusy || busy || !props.connected}
          @change=${() => props.onToggleActionSelected(proposal.id)}
        />
      </label>
      <div class="adminbot-action__main">
        <strong class="pending-action__title" title=${proposal.summary}>${title}</strong>
        ${reason ? html`<p class="pending-action__reason">${reason}</p>` : nothing}
        <div class="adminbot-action__meta">
          <span class="pill adminbot-risk adminbot-risk--${proposal.risk_tier}"
            >${proposal.risk_tier}</span
          >
          <!-- The gate, not another metadatum: whether this proposal still needs another
               human or is one click away from a real external effect. -->
          <span
            class="adminbot-action__gate"
            ?data-armed=${approvals >= required}
            title=${approvals >= required
              ? "Approval threshold met — the next approval executes this action."
              : `Needs ${required - approvals} more approval(s) before it can execute.`}
            >${approvals}/${required} approvals</span
          >
          <span>${formatTime(proposal.updated_at)}</span>
        </div>
        <details class="adminbot-fold pending-action__details" data-testid="pending-action-details">
          <summary>Details</summary>
          ${reason ? html`<p class="pending-action__full">${reason}</p>` : nothing}
          <dl class="pending-action__fields">
            <dt>Kind</dt>
            <dd>${friendly(proposal.type)}</dd>
            <dt>Asked</dt>
            <dd>${formatTime(proposal.created_at)}</dd>
            <dt>Approvers</dt>
            <dd>${proposal.approval_requirement.approver_roles.join(", ") || "n/a"}</dd>
            <dt>ID</dt>
            <dd><code>${proposal.id}</code></dd>
            <dt>Hash</dt>
            <dd><code class="adminbot-hash">${proposal.payload_hash}</code></dd>
          </dl>
        </details>
      </div>
      <div class="adminbot-action__actions">
        <button
          class="btn btn--sm primary"
          ?disabled=${busy || bulkBusy || !props.connected}
          @click=${() => props.onApprove(proposal)}
        >
          ${busy ? "Executing..." : "Execute"}
        </button>
        <button
          class="btn btn--sm pending-action__remove"
          ?disabled=${busy || bulkBusy || !props.connected}
          @click=${() => props.onRemove(proposal)}
        >
          ${busy ? "Working..." : "Remove"}
        </button>
      </div>
    </article>
  `;
}

function renderPendingActions(props: AdminBotProps) {
  const proposals = props.data.proposals;
  if (proposals.length === 0) {
    return html`<p class="pending-actions__empty" data-testid="pending-actions-empty">
      Nothing to approve.
    </p>`;
  }
  // Clearing is the only thing offered in bulk, and the asymmetry is the point: removing a
  // proposal discards a suggestion and touches nothing outside AdminBot, while executing one
  // sends the mail or writes the sheet. So there is a "Remove selected" and deliberately no
  // "Execute selected" -- see removeSelectedPendingAdminBotActions.
  const selected = new Set(props.selectedActionIds);
  const selectedCount = proposals.filter((proposal) => selected.has(proposal.id)).length;
  const allSelected = selectedCount === proposals.length;
  const bulkBusy = props.bulkActionBusy;
  return html`
    <div class="adminbot-action-bulk">
      <label class="adminbot-action-bulk__all">
        <input
          type="checkbox"
          .checked=${allSelected}
          .indeterminate=${selectedCount > 0 && !allSelected}
          ?disabled=${bulkBusy || !props.connected}
          @change=${() =>
            props.onSetSelectedActions(allSelected ? [] : proposals.map((proposal) => proposal.id))}
        />
        <span
          >${selectedCount > 0
            ? `${selectedCount} of ${proposals.length} selected`
            : `Select all ${proposals.length}`}</span
        >
      </label>
      ${selectedCount > 0 || bulkBusy
        ? html`<button
            class="btn btn--sm"
            ?disabled=${bulkBusy || !props.connected || selectedCount === 0}
            @click=${() => props.onRemoveSelectedActions()}
          >
            ${bulkBusy ? "Removing..." : `Remove selected (${selectedCount})`}
          </button>`
        : nothing}
    </div>
    <div class="adminbot-action-list">
      ${repeat(
        proposals,
        (proposal) => proposal.id,
        (proposal) => renderPendingActionRow(props, proposal, selected.has(proposal.id)),
      )}
    </div>
    ${renderQueueMore(props.data.queuePages?.proposals, proposals.length, more(props, "proposals"))}
  `;
}

function more(props: AdminBotProps, queue: PagedAdminQueue) {
  return props.onLoadMoreQueue && (() => props.onLoadMoreQueue?.(queue));
}

function papersForMember(
  member: AdminBotLabMember,
  papers: AdminBotPaperRecord[],
): AdminBotPaperRecord[] {
  const identities = [member.id, member.name, member.email]
    .filter((value): value is string => Boolean(value))
    .map((value) => value.toLocaleLowerCase());
  return papers.filter((paper) =>
    paper.authors.some((author) => identities.includes(author.toLocaleLowerCase())),
  );
}

/**
 * A paper still moving through the pipeline. Only an explicit "complete" ends it: step progress
 * (contracts/paper-progress) reaches 100% on that and nothing else, so it needs no second check.
 * Kept separate from `conferencesForMember` so the members sheet keeps listing every conference a
 * person has touched, while announcements only offer the ones with live work behind them.
 */
function isOngoingPaper(paper: AdminBotPaperRecord): boolean {
  return paper.reminder?.status !== "complete";
}

// Conferences a member has *ongoing* papers for, which is what makes them worth announcing to.
function ongoingConferencesForMember(
  member: AdminBotLabMember,
  papers: AdminBotPaperRecord[],
): string[] {
  return [
    ...new Set(papersForMember(member, papers).filter(isOngoingPaper).map(paperConference)),
  ].toSorted((left, right) => left.localeCompare(right));
}

// Conferences a member is submitting to, derived from the papers they author. There is no
// conference field on a member record, so the active papers are the only source for this filter.
function conferencesForMember(member: AdminBotLabMember, papers: AdminBotPaperRecord[]): string[] {
  return [...new Set(papersForMember(member, papers).map(paperConference))].toSorted(
    (left, right) => left.localeCompare(right),
  );
}

function signedInMember(props: AdminBotProps): AdminBotLabMember | undefined {
  return props.signedInMemberId
    ? props.data.members.find((member) => member.id === props.signedInMemberId)
    : undefined;
}

const memberFilterSelections = new WeakMap<HTMLFormElement, Map<string, string>>();
const memberSearchTimers = new WeakMap<HTMLFormElement, ReturnType<typeof setTimeout>>();
const MEMBER_SEARCH_DEBOUNCE_MS = 300;

function filterMemberSpreadsheet(form: EventTarget | null | undefined): void {
  if (!(form instanceof HTMLFormElement)) {
    return;
  }
  const sheet = form.closest<HTMLElement>(".adminbot-member-sheet");
  if (!sheet) return;
  memberFilterSelections.set(
    form,
    new Map([...form.querySelectorAll("select")].map((select) => [select.name, select.value])),
  );
  const data = new FormData(form);
  const search = getFormValue(data, "search").trim().toLocaleLowerCase();
  const status = getFormValue(data, "status");
  const project = getFormValue(data, "project");
  const paper = getFormValue(data, "paper");
  const conference = getFormValue(data, "conference");
  const selectedFacets = Object.keys(memberFacetLabels).map((key) => [
    key,
    getFormValue(data, key),
  ]);
  let visible = 0;
  for (const row of sheet.querySelectorAll<HTMLTableRowElement>("tbody tr")) {
    const facets = JSON.parse(row.dataset.facets ?? "{}") as Record<string, string[]>;
    const matches =
      selectedFacets.every(([key, value]) => !value || facets[key!]?.includes(value)) &&
      (!search || (row.dataset.search ?? "").includes(search)) &&
      (!status || row.dataset.status === status) &&
      (!project || (row.dataset.projects ?? "").split("|").includes(project)) &&
      (!paper || (row.dataset.papers ?? "").split("|").includes(paper)) &&
      (!conference || (row.dataset.conferences ?? "").split("|").includes(conference));
    row.hidden = !matches;
    if (matches) visible += 1;
  }
  const count = sheet.querySelector<HTMLElement>("[data-member-result-count]");
  if (count) {
    count.textContent = `${visible} ${visible === 1 ? "person" : "people"}`;
  }
}

/**
 * Above this many options, a field is typed into rather than picked from.
 *
 * Two reasons, and the second is what set the number. A list this long is not a dropdown anyone
 * scrolls -- `timezone` offers the 418 zones `Intl.supportedValuesOf` knows, and finding
 * America/Toronto in that is typing, not picking. And this control is drawn once per roster row:
 * the members sheet renders an edit popover for all 77 people up front, so a 418-option `<select>`
 * became 32,682 `<option>` nodes, 95% of everything on the page, none of it visible until somebody
 * clicks Edit. It cost ~3.4s to render the panel where the papers panel -- same popover-per-row
 * shape, same row count -- cost 190ms.
 *
 * A `<datalist>` fixes the duplication because it is referenced by id: one list in the document
 * serves every input that names it, however many rows there are. Set well above the longest real
 * vocabulary (member roles, 10) so this never quietly turns a genuine dropdown into a text box.
 */
const INLINE_OPTION_LIMIT = 40;

/**
 * Paper titles shown in a roster row before "+N more". The titles are already listed by name in
 * the row's first cell; a prolific member's full list there made each row a paragraph, and the
 * search box finds the rest.
 */
/** One paper on the row, the rest counted: three stacked titles made each row five lines tall. */
const ROW_PAPER_PREVIEW = 1;

/** The shared `<datalist>` id for a field whose options are too many to inline per row. */
function sharedOptionListId(fieldKey: string): string {
  return `adminbot-field-options-${fieldKey}`;
}

/** Fields whose options are shared through a datalist rather than repeated in every row. */
function sharedOptionFields(): ProfileField[] {
  return PROFILE_FIELDS.filter(
    (field) => field.type === "dropdown" && (field.options?.length ?? 0) > INLINE_OPTION_LIMIT,
  );
}

/**
 * The shared option lists, rendered once for the whole panel.
 *
 * Must be in the document for the inputs that name it to offer anything, but not inside any one
 * row -- putting it in the row loop is the duplication this exists to remove.
 */
function renderSharedOptionLists() {
  return html`${sharedOptionFields().map(
    (field) => html`<datalist id=${sharedOptionListId(field.key)}>
      ${(field.options ?? []).map((option) => html`<option value=${option}></option>`)}
    </datalist>`,
  )}`;
}

// Shared roster fields for the admin add/edit-member popovers. When a member is
// supplied the fields are prefilled and the id is locked, so the same
// submitMemberForm/onSaveMember upsert path edits the existing record (PUT is an
// id-keyed merge) instead of creating a new one.
/**
 * One registry field as an admin control.
 *
 * Deliberately plainer than the profile page's version of the same field: this is a roster editor
 * an admin passes through quickly, not the page a member fills in once, so there is no country
 * picker, no photo upload and no per-field account check. The `name` is the field key, which is
 * also the wire name, so `submitMemberForm` reads the form back without a translation table.
 */
function renderRegistryField(
  field: ProfileField,
  member: AdminBotLabMember | undefined,
  fallback: string,
) {
  const raw = member ? (member as unknown as Record<string, unknown>)[field.key] : undefined;
  const value = Array.isArray(raw)
    ? raw.join(", ")
    : raw === undefined || raw === null
      ? fallback
      : String(raw);
  const label = html`<span
    >${field.key === "role" ? "Career stage / lab role" : t(field.labelKey)}</span
  >`;
  const control = (() => {
    switch (field.type) {
      case "dropdown":
        // Long lists are typed into against one shared datalist; see INLINE_OPTION_LIMIT. The
        // control still posts under the field key, so submitMemberForm reads it back unchanged.
        if ((field.options?.length ?? 0) > INLINE_OPTION_LIMIT) {
          return html`<input
            name=${field.key}
            list=${sharedOptionListId(field.key)}
            placeholder="Not set"
            .value=${value}
            autocomplete="off"
          />`;
        }
        return html`<select name=${field.key}>
          <option value="" ?selected=${!value}>Not set</option>
          ${(field.options ?? []).map(
            (option) =>
              html`<option value=${option} ?selected=${option === value}>${option}</option>`,
          )}
        </select>`;
      case "multi_dropdown": {
        // Same control as the member's own page, so an admin and the member see one answer shape.
        const held = parseAdminBotMemberRoles(value);
        return renderMultiSelectField({
          name: field.key,
          label: t(field.labelKey),
          // The same empty-answer wording the single-answer dropdown above uses, so a record with
          // no role reads identically whichever control is asking.
          placeholder: "Not set",
          options: multiSelectOptionsFor(
            (field.options ?? []).filter(
              (option) => field.key !== "role" || option !== "External Collaborator",
            ),
            held,
          ),
          selected: new Set(held.map((entry) => entry.toLowerCase())),
          rootClass: "adminbot-form__multi",
          optionClass: "adminbot-form__multi-option",
          testId: `member-form-multi-${field.key}`,
        });
      }
      case "paragraph":
        return html`<textarea
          name=${field.key}
          rows="3"
          maxlength=${ifDefined(field.maxLength)}
          .value=${value}
        ></textarea>`;
      case "numeric":
        return html`<input
          name=${field.key}
          type="number"
          min=${ifDefined(field.min)}
          max=${ifDefined(field.max)}
          .value=${value}
        />`;
      case "month_day":
        return renderMonthDayControl(field.key, value);
      case "month":
        return html`<input
          name=${field.key}
          type=${!value || /^[0-9]{4}-(0[1-9]|1[0-2])$/.test(value) ? "month" : "text"}
          pattern=${ifDefined(field.pattern)}
          .value=${value}
        />`;
      case "date":
        return html`${renderDateControl(
          html`<input name=${field.key} type="date" .value=${live(value)} />`,
          value,
        )}`;
      case "link":
        return html`<input
          name=${field.key}
          type="url"
          placeholder=${field.example}
          .value=${value}
        />`;
      // `list` is stored as an array and edited here as one comma-separated line, the same way the
      // old hand-written researchTopics/projects inputs did it. `phone` and `image` are single
      // stored strings, so a plain box is the honest control for both.
      // No `required` marks here, even for fields the completion ledger calls mandatory: this is
      // a roster editor, and an admin saving whatever they currently know beats a form that
      // refuses the whole record over one empty box. The blanks still count against profile
      // completion — being save-able and being chased are separate questions.
      default:
        return html`<input
            name=${field.key}
            placeholder=${field.example}
            pattern=${ifDefined(field.pattern)}
            .value=${value}
            ?required=${field.key === "name" && !member}
            list=${ifDefined(
              field.key === "location"
                ? `member-city-options-${member?.id ?? "new"}`
                : field.key === "affiliation"
                  ? `member-affiliation-options-${member?.id ?? "new"}`
                  : undefined,
            )}
          />${field.key === "location"
            ? html`<datalist id=${`member-city-options-${member?.id ?? "new"}`}>
                ${MEMBER_CITY_OPTIONS.map((option) => html`<option value=${option}></option>`)}
              </datalist>`
            : field.key === "affiliation"
              ? html`<datalist id=${`member-affiliation-options-${member?.id ?? "new"}`}>
                  ${MEMBER_AFFILIATION_OPTIONS.map(
                    (option) => html`<option value=${option}></option>`,
                  )}
                </datalist>`
              : nothing}`;
    }
  })();
  // A `<label>` wrapping the multi-answer control would forward a click on the word "Role" to the
  // first checkbox inside it, so that one gets a plain container and the group carries its own
  // accessible name instead.
  return field.type === "multi_dropdown"
    ? html`<div class="adminbot-form__field">${label}${control}</div>`
    : html`<label class="adminbot-form__field">${label}${control}</label>`;
}

/**
 * Member type, as checkboxes: the one field that decides both what somebody is and what they may
 * do. There is no separate Privilege field -- the service derives it (`adminbot-admin` = admin,
 * `full` = member, a collaboration type = external collaborator with that subgroup).
 *
 * The vocabulary is a floor, not a ceiling: tokens the record holds that the list does not (the
 * sheet gains tags before the code does) keep a box, checked, so saving does not drop them. An
 * admin whose type predates the tag gets `adminbot-admin` ticked, so their first save keeps their
 * access rather than quietly removing it.
 */
function renderMemberTypeField(member?: AdminBotLabMember) {
  const held = (member?.member_type ?? "")
    .split(",")
    .map((token) => token.trim())
    .filter(Boolean);
  const hasAdminTag = held.some((token) =>
    ["adminbot-admin", "admin"].includes(token.toLowerCase()),
  );
  if (isAdminPrivilegeLevel(member?.privilege_level) && !hasAdminTag) {
    held.push("adminbot-admin");
  }
  return html`<div class="adminbot-form__field" data-no-autosave>
    <span>Membership / access</span>
    ${renderMultiSelectField({
      name: "memberType",
      label: "Member type",
      placeholder: "Not set",
      options: multiSelectOptionsFor(adminBotMemberTypes, held),
      selected: new Set(held.map((token) => token.toLowerCase())),
      rootClass: "adminbot-form__multi",
      optionClass: "adminbot-form__multi-option",
      testId: "member-form-member-type",
    })}
    <small
      >Sets their access: adminbot-admin is admin, full is a lab member, anything else is an
      external collaborator. Applied when you press Save member.</small
    >
  </div>`;
}

/**
 * The standing meetings they are on, as checkboxes, read from the lab calendar's guest lists.
 *
 * Only rendered when the list actually loaded. The `meetingsLoaded` marker is what tells the save
 * to send the ticks at all: without it a failed calendar read would submit "no meetings", and the
 * service would take the person off every one.
 */
function renderMeetingsField(
  member: AdminBotLabMember | undefined,
  standing: AdminBotStandingMeetingsState | undefined,
) {
  if (!standing) {
    return nothing;
  }
  if (!standing.loadedAt) {
    return html`<div class="adminbot-form__field">
      <span>Meetings</span>
      <small>${standing.error ?? "Loading the lab's meetings…"}</small>
    </div>`;
  }
  const addresses = new Set(
    [member?.calendar_email, member?.email, member?.correspondence_email]
      .map((email) => (email ?? "").trim().toLowerCase())
      .filter(Boolean),
  );
  const attending = standing.meetings.filter((meeting) =>
    meeting.attendees.some((address) => addresses.has(address)),
  );
  return html`<div class="adminbot-form__field" data-no-autosave>
    <span>Meetings</span>
    <input type="hidden" name="meetingsLoaded" value="1" />
    ${renderMultiSelectField({
      name: "meetings",
      label: "Meetings",
      placeholder: "None",
      options: standing.meetings.map((meeting) => ({ value: meeting.id, label: meeting.title })),
      selected: new Set(attending.map((meeting) => meeting.id.toLowerCase())),
      rootClass: "adminbot-form__multi",
      optionClass: "adminbot-form__multi-option",
      testId: "member-form-meetings",
    })}
    <small>Theme meetings and Monday only. Project calls are managed separately.</small>
    <details>
      <summary>Calendar invitations</summary>
      <small
        >Changes apply on Save member. Full membership adds Monday through its access workflow.
        Zurich lunch uses the configured location-based sweep and approval queue; setting a city
        does not immediately send an invitation.</small
      >
    </details>
  </div>`;
}

// Shared roster fields for the admin add/edit-member popovers. When a member is
// supplied the fields are prefilled and the id is locked, so the same
// submitMemberForm/onSaveMember upsert path edits the existing record (PUT is an
// id-keyed merge) instead of creating a new one. Changing the id is its own
// route (Change ID), never this upsert, which would fork the record.
//
// Everything below the governance block is rendered from the shared member field registry, so
// this editor and the member's own Profile page ask for exactly the same facts. They used not to:
// the roster editor stopped at twenty fields and reassembled five of them into `notes` lines, so
// an admin could not fill in a preferred name, a correspondence email, a CV link or any social
// but GitHub -- on a record where the member themselves could.
function renderMemberFormFields(
  member?: AdminBotLabMember,
  standingMeetings?: AdminBotStandingMeetingsState,
  onRenameMember?: AdminBotProps["onRenameMember"],
  onChangeMemberEmail?: AdminBotProps["onChangeMemberEmail"],
) {
  const noteDraft = parseMemberNotes(member?.notes);
  const editing = member !== undefined;
  // Old records still carry these as "Label: value" lines in `notes`. The columns are the truth
  // now (see migrateMemberNotesToFields), so the note line is only ever a prefill for a record
  // that predates them -- saving writes the column and the line stops being read.
  const legacyFallback: Record<string, string> = {
    location: noteDraft.location,
    joined_month: noteDraft.joinedMonth || (!editing ? new Date().toISOString().slice(0, 7) : ""),
    research_topics: noteDraft.researchInterests,
    calendar_email: noteDraft.calendarEmail,
    whatsapp: noteDraft.whatsapp,
    github_url: noteDraft.github,
    personal_website: noteDraft.website,
  };
  return html`
    <div class="form-grid adminbot-form__grid">
      <label class="adminbot-form__field"
        ><span>Member id</span
        ><input
          name="id"
          placeholder=${member ? "pat" : "Generated automatically"}
          .value=${member?.id ?? ""}
          ?readonly=${editing}
          ?required=${editing}
        />${member && onRenameMember
          ? html`<button
              class="btn btn--sm"
              type="button"
              data-testid="member-change-id"
              @click=${(event: Event) => changeMemberId(event, member, onRenameMember)}
            >
              Change ID
            </button>`
          : nothing}<small
          >${editing
            ? "Links their papers, sign-in and settings. Change ID moves all of those to the new ID; to fix how their name reads, edit the name below instead."
            : "Optional. Generated from their name; duplicate names get a unique suffix."}</small
        ></label
      >
      <label class="adminbot-form__field"
        ><span>Email</span
        ><input
          name="email"
          type="email"
          placeholder="pat@example.test"
          .value=${member?.email ?? ""}
          ?readonly=${editing}
          data-testid="member-form-email"
        />${member && onChangeMemberEmail
          ? html`<button
              class="btn btn--sm"
              type="button"
              data-testid="member-change-email"
              @click=${(event: Event) => changeMemberEmail(event, member, onChangeMemberEmail)}
            >
              Change sign-in email
            </button>`
          : nothing}</label
      >
      ${editing
        ? html`<p class="adminbot-form__hint" data-testid="member-form-email-locked">
            Email is the login identity, so this form never rewrites it: a stray edit would move the
            member's sign-in to an address they may not
            have.${onChangeMemberEmail
              ? " Change sign-in email moves it on purpose, and their password reset with it."
              : " A correction goes through an admin's Change sign-in email."}
          </p>`
        : nothing}
      <label class="adminbot-form__field"
        ><span>Slack user id</span
        ><input name="slackUserId" placeholder="U0123456789" .value=${member?.slack_user_id ?? ""}
      /></label>
      ${renderMemberTypeField(member)} ${renderMeetingsField(member, standingMeetings)}
      <label class="adminbot-form__field adminbot-form__field--check">
        <input
          type="checkbox"
          name="receivesNudges"
          ?checked=${member ? member.receives_nudges === true : true}
        />
        <span>AdminBot may contact them</span>
        <small
          >On for new members unless turned off. Existing contact preferences are preserved. Turn
          off to stop profile reminders, paper chases, and meeting nudges.</small
        >
      </label>
      <label class="adminbot-form__field"
        ><span>Status</span
        ><select name="status">
          ${memberStatusOptions.map(
            (option) =>
              html`<option
                value=${option.value}
                ?selected=${option.value === (member ? memberDisplayStatus(member) : "active")}
              >
                ${option.label}
              </option>`,
          )}
        </select></label
      >
      ${PROFILE_FIELDS.map((field) =>
        renderRegistryField(field, member, legacyFallback[field.key] ?? ""),
      )}
    </div>
    <label class="adminbot-form__field"
      ><span>Background / reason for adding this person</span
      ><textarea
        name="notes"
        rows="4"
        placeholder="Brief background, collaboration context, and why they are joining"
      >
${noteDraft.notes}</textarea
      >
    </label>
  `;
}

/**
 * One member's edit history, opened from their roster row.
 *
 * A popover rather than a row expansion: this sheet pans sideways and every column is in play, so
 * a row that grows downward pushes the person the admin is comparing against off the screen.
 *
 * Loaded on the button, not with the page. Drawing the roster already costs a request per panel
 * that wants one, and forty histories nobody asked for is the kind of thing that makes a tab feel
 * slow for a question asked once a week.
 */
function renderMemberEditsPopover(member: AdminBotLabMember, index: number, props: AdminBotProps) {
  const editsId = `adminbot-member-edits-${index}`;
  const state = props.recentEdits?.[recentEditsKey("member", member.id)] ?? EMPTY_RECENT_EDITS;
  return html`
    <article
      class="adminbot-editor-card adminbot-popover"
      id=${editsId}
      popover
      data-testid=${`member-edits-${member.id}`}
    >
      <button
        class="btn btn--sm adminbot-popover__close"
        type="button"
        popovertarget=${editsId}
        popovertargetaction="hide"
      >
        Close
      </button>
      <div class="card-title">${t("recentEdits.title")}</div>
      <div class="card-sub">
        ${member.name} · ${member.id}
        ${state.loading && state.updates.length
          ? html`<span class="recent-edits__loading">${t("recentEdits.loading")}</span>`
          : nothing}
      </div>
      <div class="recent-edits recent-edits--flat">
        ${renderRecentEditsBody({ ...state, subject: "member" })}
      </div>
    </article>
  `;
}

function changeMemberId(
  event: Event,
  member: AdminBotLabMember,
  onRenameMember: NonNullable<AdminBotProps["onRenameMember"]>,
): void {
  const newId = globalThis.prompt?.(`New member ID for ${member.name}:`, member.id)?.trim();
  if (!newId || newId === member.id) {
    return;
  }
  if (
    !globalThis.confirm?.(
      `Change ${member.name}'s member ID from "${member.id}" to "${newId}"?\n\n` +
        `Their papers, sign-in, sessions and settings move to the new ID. ` +
        `Links that spell out the old ID stop working.`,
    )
  ) {
    return;
  }
  // A queued autosave carries the old id, and landing after the rename would upsert a fresh record
  // under it -- a ghost of the member just moved. Drop it; the roster reloads after the rename.
  const form = (event.currentTarget as Element | null)?.closest("form");
  if (form) {
    const pending = memberAutosaveTimers.get(form);
    if (pending !== undefined) {
      clearTimeout(pending);
      memberAutosaveTimers.delete(form);
    }
    form.closest<HTMLElement>("[popover]")?.hidePopover();
  }
  onRenameMember(member.id, newId);
}

function changeMemberEmail(
  event: Event,
  member: AdminBotLabMember,
  onChangeMemberEmail: NonNullable<AdminBotProps["onChangeMemberEmail"]>,
): void {
  const current = member.email ?? "";
  const newEmail = globalThis
    .prompt?.(`New sign-in email for ${member.name}:`, current)
    ?.trim()
    .toLowerCase();
  if (!newEmail || newEmail === current.trim().toLowerCase()) {
    return;
  }
  if (
    !globalThis.confirm?.(
      `Change ${member.name}'s sign-in email from "${current || "(none)"}" to "${newEmail}"?\n\n` +
        `They sign in with the new address from now on, and a password reset goes there ` +
        `(unless they set a correspondence email). Any reset link already sent to the old ` +
        `address stops working. They stay signed in where they are.`,
    )
  ) {
    return;
  }
  // A queued autosave carries the old email in the record it saves; landing after the change it
  // would put the roster's copy back out of step with the sign-in. Drop it; the roster reloads.
  const form = (event.currentTarget as Element | null)?.closest("form");
  if (form) {
    const pending = memberAutosaveTimers.get(form);
    if (pending !== undefined) {
      clearTimeout(pending);
      memberAutosaveTimers.delete(form);
    }
    form.closest<HTMLElement>("[popover]")?.hidePopover();
  }
  onChangeMemberEmail(member.id, newEmail);
}

function renderMemberEditPopover(member: AdminBotLabMember, index: number, props: AdminBotProps) {
  const editId = `adminbot-edit-member-${index}`;
  // The shell is always here: `popovertarget` resolves against the id, so the button needs it in
  // the document to have anything to open. Only the form inside waits for the first click --
  // see `openedMemberEditors`.
  return html`
    <article class="adminbot-editor-card adminbot-popover" id=${editId} popover>
      <button
        class="btn btn--sm adminbot-popover__close"
        type="button"
        popovertarget=${editId}
        popovertargetaction="hide"
      >
        Close
      </button>
      <div class="card-title">Edit member</div>
      <div class="card-sub">${member.name} · ${member.id}</div>
      ${props.mode === "admin"
        ? html`<adminbot-practice-member-switch
            member-id=${member.id}
            name=${member.name}
          ></adminbot-practice-member-switch>`
        : nothing}
      ${openedMemberEditors.has(member.id)
        ? html`<form
              class="adminbot-form"
              @submit=${(event: Event) => submitMemberForm(event, props)}
              @input=${(event: Event) => queueMemberAutosave(event, props)}
              @change=${(event: Event) => queueMemberAutosave(event, props)}
            >
              <adminbot-member-guide-status
                style="grid-column: 1 / -1"
                .memberId=${member.id}
                .requirePreview=${member.member_type
                  ?.split(",")
                  .some((part) => part.trim() === "acquaintance")}
              ></adminbot-member-guide-status>
              ${props.mode === "admin"
                ? html`<adminbot-field-update
                    style="grid-column: 1 / -1"
                    subjectKind="member"
                    .subjectId=${member.id}
                    @field-update-applied=${() => props.onRefresh()}
                  ></adminbot-field-update>`
                : nothing}
              ${props.mode === "admin"
                ? html`<adminbot-member-conversations
                    .memberId=${member.id}
                    .memberName=${member.name}
                  ></adminbot-member-conversations>`
                : nothing}
              ${member.member_type?.split(",").some((part) => part.trim() === "acquaintance")
                ? html`<adminbot-acquaintance-welcome
                    style="grid-column:1 / -1"
                    .memberId=${member.id}
                    .sessionToken=${loadStoredMemberSession()?.sessionToken ?? ""}
                  ></adminbot-acquaintance-welcome>`
                : nothing}
              ${renderMemberFormFields(
                member,
                props.standingMeetings,
                props.mode === "admin" ? props.onRenameMember : undefined,
                props.mode === "admin" ? props.onChangeMemberEmail : undefined,
              )}
              ${props.notice?.kind === "error"
                ? html`<div class="callout danger" role="alert" style="grid-column: 1 / -1">
                    ${props.notice.text}
                  </div>`
                : nothing}
              <div class="adminbot-form__actions">
                <button class="btn btn--sm primary" type="submit">Save member</button>
              </div>
            </form>
            ${renderDeleteMember(member, props)}`
        : nothing}
    </article>
  `;
}

/**
 * The delete, at the bottom of the edit card and styled as the danger it is.
 *
 * Inside the edit popover rather than on the roster row on purpose: a row is something an admin
 * scans past, and a one-click delete sitting in a scannable list is a mis-click waiting to happen.
 * Opening the record first means the person deleting it has already looked at who it is.
 *
 * The confirm names the id as well as the name, because on this roster the names repeat -- that is
 * what the duplicates panel above exists for -- and "Delete Terry Zhang?" is not a question anyone
 * can answer correctly when there are two of them.
 */
function renderDeleteMember(member: AdminBotLabMember, props: AdminBotProps) {
  if (props.mode !== "admin" || !props.onDeleteMember) {
    return nothing;
  }
  return html`
    <p class="adminbot-form__danger">
      <button
        class="btn btn--sm danger"
        type="button"
        data-testid=${`member-delete-${member.id}`}
        @click=${() => {
          if (
            globalThis.confirm?.(
              `Delete "${member.name}" (${member.id})?\n\n` +
                `Their roster row goes, along with every notification, badge, reimbursement and ` +
                `nudge record that named them. Papers they are credited on stay, but stop naming ` +
                `them.\n\nThis cannot be undone. To keep their history, merge them instead.`,
            )
          ) {
            props.onDeleteMember?.(member);
          }
        }}
      >
        Delete member
      </button>
      <span class="muted">Removes the record entirely. Merge instead to keep their history.</span>
    </p>
  `;
}

// Restricted self-edit popover for a member's own row. Deliberately a separate field set
// from renderMemberFormFields: no id/email/privilege/status inputs exist here, so the
// non-admin path cannot even express a governance change.
function renderMemberSelfEditPopover(
  member: AdminBotLabMember,
  index: number | "own",
  props: AdminBotProps,
) {
  const editId = `adminbot-self-edit-member-${index}`;
  const noteDraft = parseMemberNotes(member.notes);
  // Prefill only, for records that predate the columns -- see the same map in the admin editor.
  const selfLegacyFallback: Record<string, string> = {
    location: noteDraft.location,
    joined_month: noteDraft.joinedMonth,
    research_topics: noteDraft.researchInterests,
    calendar_email: noteDraft.calendarEmail,
    whatsapp: noteDraft.whatsapp,
    github_url: noteDraft.github,
    personal_website: noteDraft.website,
  };
  return html`
    <article class="adminbot-editor-card adminbot-popover" id=${editId} popover>
      <button
        class="btn btn--sm adminbot-popover__close"
        type="button"
        popovertarget=${editId}
        popovertargetaction="hide"
      >
        Close
      </button>
      <div class="card-title">Edit my profile</div>
      <div class="card-sub">
        Access level, status, and email are managed by admins and cannot be changed here.
      </div>
      ${openedMemberEditors.has(member.id)
        ? html`<form
              class="adminbot-form"
              @submit=${(event: Event) => submitSelfProfileForm(event, member.id, props)}
            >
              <div class="form-grid adminbot-form__grid">
                ${PROFILE_FIELDS.filter((field) => !field.adminOnly).map((field) =>
                  renderRegistryField(field, member, selfLegacyFallback[field.key] ?? ""),
                )}
                <label class="adminbot-form__field"
                  ><span>Slack user id</span
                  ><input name="slackUserId" .value=${member.slack_user_id ?? ""}
                /></label>
              </div>
              <label class="adminbot-form__field"
                ><span>Additional notes</span
                ><textarea name="notes" rows="4">${noteDraft.notes}</textarea>
              </label>
              <div class="adminbot-form__actions">
                <button class="btn btn--sm primary" type="submit">Save my profile</button>
              </div>
            </form>
            ${renderAvailabilitySchedule(
              member.availability,
              member.time_off,
              member.name ?? member.id,
            )}`
        : nothing}
    </article>
  `;
}

// Row edit affordance. Admins get the full governance field set on every row; anyone else
// gets the restricted self-edit form on their own row only, and nothing on other rows.
type MemberRowEdit = "admin" | "self" | "none";

function memberRowEdit(member: AdminBotLabMember, props: AdminBotProps): MemberRowEdit {
  if (props.mode === "admin") {
    return "admin";
  }
  return props.signedInMemberId && member.id === props.signedInMemberId ? "self" : "none";
}

/** Up to two tags, then "+N" — a row is one line, the editor holds the rest. */
const MEMBER_ROW_TAGS = 2;
function renderMemberTags(values: readonly string[] | undefined) {
  const list = values ?? [];
  if (list.length === 0) {
    return "—";
  }
  return html`${list
    .slice(0, MEMBER_ROW_TAGS)
    .map((value) => html`<span class="adminbot-tag" title=${value}>${value}</span>`)}${list.length >
  MEMBER_ROW_TAGS
    ? html`<span
        class="adminbot-tag adminbot-tag--more"
        title=${list.slice(MEMBER_ROW_TAGS).join(", ")}
        >+${list.length - MEMBER_ROW_TAGS}</span
      >`
    : nothing}`;
}

function renderMemberSpreadsheet(props: AdminBotProps, allMembers: AdminBotLabMember[]) {
  const page = props.memberList;
  const papers = props.data.papers;
  const members = page
    ? allMembers.map(normalizeMemberLists)
    : allMembers
        .map(normalizeMemberLists)
        .toSorted((a, b) =>
          (memberJoinedMonth(a) || "9999").localeCompare(memberJoinedMonth(b) || "9999"),
        );
  const facets = new Map(
    members.map((member) => [member.id, memberFacets(member, props.standingMeetings)]),
  );
  const ownMember = signedInMember(props);
  const ownMemberOutsidePage =
    props.mode === "general" &&
    page !== undefined &&
    ownMember !== undefined &&
    !members.some((member) => member.id === ownMember.id);
  const total = page?.total ?? members.length;
  const requestPage = (form: HTMLFormElement) => {
    const data = new FormData(form);
    const filters = Object.fromEntries(
      memberRosterFilterKeys
        .map((key) => [key, getFormValue(data, key === "q" ? "search" : key).trim()])
        .filter(([, value]) => value),
    );
    props.onMemberListChange?.(filters, 0);
  };
  const statuses =
    page?.options.status ??
    [...new Set(members.map((member) => memberDisplayStatus(member)))].toSorted();
  const projects =
    page?.options.project ??
    [...new Set(members.flatMap((member) => member.projects ?? []))].toSorted();
  const paperTitles =
    page?.options.paper ?? [...new Set(papers.map((paper) => paper.title))].toSorted();
  // Only conferences someone on the roster is actually submitting to, so the options match what
  // selecting one can return.
  const conferences =
    page?.options.conference ??
    [...new Set(members.flatMap((member) => conferencesForMember(member, papers)))].toSorted(
      (left, right) => left.localeCompare(right),
    );
  const facetFields: FilterBarField[] = Object.entries(memberFacetLabels).map(([key, label]) => {
    const facet = key as keyof typeof memberFacetLabels;
    const options =
      (facet === "meeting" && page
        ? props.standingMeetings?.meetings.map((meeting) => meeting.id)
        : facet !== "meeting"
          ? page?.options[facet]
          : undefined) ??
      [
        ...new Set([
          ...(facet === "membership" ? adminBotMemberTypes : []),
          ...members.flatMap((member) => facets.get(member.id)![facet]),
        ]),
      ].toSorted();
    const unavailable = facet === "meeting" && !props.standingMeetings?.loadedAt;
    return {
      name: key,
      label,
      value: page?.filters[key as keyof MemberRosterFilters],
      anyLabel: unavailable ? "Invitations unavailable" : "Any",
      disabled: unavailable,
      options: filterOptions(options, (value) =>
        facet === "meeting"
          ? (props.standingMeetings?.meetings.find((meeting) => meeting.id === value)?.title ??
            value)
          : facet === "membership"
            ? friendly(value)
            : value,
      ),
    };
  });
  const filterFields: FilterBarField[] = [
    {
      name: "status",
      label: "Status",
      value: page?.filters.status,
      options: filterOptions(statuses, friendly),
    },
    {
      name: "project",
      label: "Project",
      value: page?.filters.project,
      options: filterOptions(projects),
    },
    // Search already matches paper titles (the server-side roster search includes them too).
    // Past a short list a dropdown of every title is scrolling, not picking, and in a lab with
    // 1,500 papers it was most of the page.
    ...(paperTitles.length <= INLINE_OPTION_LIMIT
      ? [
          {
            name: "paper",
            label: "Paper",
            value: page?.filters.paper,
            options: filterOptions(paperTitles),
          },
        ]
      : []),
    {
      name: "conference",
      label: "Conference",
      value: page?.filters.conference,
      options: filterOptions(conferences),
    },
    ...facetFields,
  ];
  return html`
    <section class="adminbot-member-sheet adminbot-member-sheet--rows">
      ${renderSharedOptionLists()}
      <form
        class="adminbot-member-filters adminbot-member-toolbar"
        ${ref((form) => {
          // Restore selections by value after options/rows change, then reapply the filters.
          if (form instanceof HTMLFormElement) {
            const bar = form.querySelector<AdminBotFilterBar>("adminbot-filter-bar");
            const restore = () => {
              const selections = memberFilterSelections.get(form);
              for (const select of form.querySelectorAll("select")) {
                const value = page
                  ? (page.filters[select.name as keyof MemberRosterFilters] ?? "")
                  : (selections?.get(select.name) ?? "");
                select.value = [...select.options].some((option) => option.value === value)
                  ? value
                  : "";
              }
              bar?.sync();
              const search = form.elements.namedItem("search");
              const seeded = search instanceof HTMLInputElement ? takeMemberSearchSeed() : null;
              if (seeded !== null && search instanceof HTMLInputElement) {
                search.value = seeded;
                search.scrollIntoView({ block: "nearest" });
              }
              if (page) {
                if (seeded !== null) {
                  props.onMemberListChange?.({ ...page.filters, q: seeded }, 0);
                }
              } else {
                filterMemberSpreadsheet(form);
              }
            };
            // The bar draws its selects on connect; when new options are still on their way, wait.
            if (bar?.isUpdatePending) {
              void bar.updateComplete.then(restore);
            } else {
              restore();
            }
          }
        })}
        @input=${(event: Event) => {
          const form = event.currentTarget as HTMLFormElement;
          if (!page) {
            filterMemberSpreadsheet(form);
          } else if (event.target instanceof HTMLInputElement) {
            // The server-side roster searches as you type, once typing pauses.
            clearTimeout(memberSearchTimers.get(form));
            memberSearchTimers.set(
              form,
              setTimeout(() => requestPage(form), MEMBER_SEARCH_DEBOUNCE_MS),
            );
          }
        }}
        @change=${(event: Event) => {
          if (page && event.target instanceof HTMLSelectElement) {
            requestPage(event.currentTarget as HTMLFormElement);
          } else if (!page) {
            filterMemberSpreadsheet(event.currentTarget);
          }
        }}
        @submit=${(event: Event) => {
          event.preventDefault();
          if (page) {
            const form = event.currentTarget as HTMLFormElement;
            clearTimeout(memberSearchTimers.get(form));
            requestPage(form);
          }
        }}
      >
        <adminbot-filter-bar
          placeholder="Search people"
          search-label="Search people"
          .searchValue=${page?.filters.q ?? ""}
          .fields=${filterFields}
          ?disabled=${page?.loading ?? false}
        ></adminbot-filter-bar>
        <span
          class="adminbot-member-toolbar__count"
          data-member-result-count
          .textContent=${`${total} ${total === 1 ? "person" : "people"}`}
        ></span>
        ${ownMemberOutsidePage && ownMember
          ? html`<button
              class="btn btn--sm"
              type="button"
              popovertarget="adminbot-self-edit-member-own"
              @click=${() => openMemberEditor(ownMember.id, props)}
            >
              Edit my profile
            </button>`
          : nothing}
      </form>
      <div class="adminbot-member-sheet__scroll">
        <table>
          <thead>
            <tr>
              <th>Person</th>
              <th>Role</th>
              <th>Status</th>
              <th>Projects</th>
              <th>Topics</th>
              <th>Location</th>
              <th class="num">Papers</th>
              <th><span class="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            ${members.map((member, index) => {
              const rowEdit = memberRowEdit(member, props);
              // A /lab/members/roster row carries its papers already matched on the server (and
              // omits the field when there are none), so the Lab Members tab need not download
              // every paper. Rows from the unpaged roster are matched against the loaded papers.
              const memberPapers: Array<{ title: string; conference: string }> =
                member.roster_papers ??
                papersForMember(member, papers).map((entry) => ({
                  title: entry.title,
                  conference: paperConference(entry),
                }));
              const noteDraft = parseMemberNotes(member.notes);
              const search = [
                member.name,
                member.email,
                member.role,
                member.affiliation,
                member.location,
                member.timezone,
                member.slack_user_id,
                noteDraft.joinedMonth,
                noteDraft.calendarEmail,
                noteDraft.whatsapp,
                noteDraft.github,
                noteDraft.website,
                ...(member.research_topics ?? []),
                ...(member.projects ?? []),
                ...memberPapers.map((entry) => entry.title),
                ...memberPapers.map((entry) => entry.conference),
              ]
                .filter(Boolean)
                .join(" ")
                .toLocaleLowerCase();
              return html`<tr
                data-member-id=${member.id}
                data-facets=${JSON.stringify(facets.get(member.id))}
                data-search=${search}
                data-status=${memberDisplayStatus(member)}
                data-projects=${(member.projects ?? []).join("|")}
                data-papers=${memberPapers.map((entry) => entry.title).join("|")}
                data-conferences=${[...new Set(memberPapers.map((entry) => entry.conference))].join(
                  "|",
                )}
              >
                <td class="adminbot-member-sheet__person">
                  <strong>${member.name}</strong>${renderMemberBadgeSymbols(member.assigned_badges)}
                  ${member.email ? html`<small>${member.email}</small>` : nothing}
                  ${memberPapers.length
                    ? html`<span class="adminbot-member-sheet__papers">
                        ${memberPapers
                          .slice(0, ROW_PAPER_PREVIEW)
                          .map(
                            (entry) =>
                              html`<span
                                class="adminbot-tag adminbot-tag--paper"
                                title=${entry.title}
                                >${entry.title}</span
                              >`,
                          )}
                        ${memberPapers.length > ROW_PAPER_PREVIEW
                          ? html`<span class="adminbot-tag adminbot-tag--more"
                              >+${memberPapers.length - ROW_PAPER_PREVIEW} more</span
                            >`
                          : nothing}
                      </span>`
                    : nothing}
                </td>
                <td>
                  ${member.role ??
                  privilegeLabels[member.privilege_level] ??
                  friendly(member.privilege_level)}
                </td>
                <td>
                  <span class="adminbot-status adminbot-status--${memberDisplayStatus(member)}"
                    >${friendly(memberDisplayStatus(member))}</span
                  >
                </td>
                <td>${renderMemberTags(member.projects)}</td>
                <td>${renderMemberTags(member.research_topics)}</td>
                <td>${member.location ?? noteDraft.location ?? "—"}</td>
                <td class="num">${memberPapers.length || "—"}</td>
                <td class="adminbot-member-sheet__actions">
                  ${rowEdit === "none"
                    ? nothing
                    : html`<button
                        class="btn btn--sm adminbot-member-sheet__edit"
                        type="button"
                        popovertarget=${rowEdit === "admin"
                          ? `adminbot-edit-member-${index}`
                          : `adminbot-self-edit-member-${index}`}
                        @click=${() => openMemberEditor(member.id, props)}
                      >
                        ${rowEdit === "admin" ? "Edit" : "Edit my profile"}
                      </button>`}
                  ${props.mode === "admin"
                    ? html`<adminbot-practice-member-switch
                        member-id=${member.id}
                        name=${member.name}
                      ></adminbot-practice-member-switch>`
                    : nothing}
                  ${props.onViewAsMember && member.id !== props.signedInMemberId
                    ? html`<button
                        class="btn btn--sm btn--ghost adminbot-member-sheet__edit"
                        type="button"
                        title=${t("impersonation.viewAsTitle", { name: member.name })}
                        @click=${() => props.onViewAsMember?.(member)}
                      >
                        ${t("impersonation.viewAs")}
                      </button>`
                    : nothing}
                  ${props.mode === "admin" && props.onLoadRecentEdits
                    ? html`<button
                        class="btn btn--sm btn--ghost adminbot-member-sheet__edit"
                        type="button"
                        data-testid=${`member-edits-open-${member.id}`}
                        popovertarget=${`adminbot-member-edits-${index}`}
                        @click=${() => props.onLoadRecentEdits?.("member", member.id)}
                      >
                        ${t("recentEdits.title")}
                      </button>`
                    : nothing}
                  ${member.id === props.signedInMemberId && props.onShowOnboardingWelcome
                    ? html`<button
                        class="btn btn--sm btn--ghost adminbot-member-sheet__edit"
                        type="button"
                        @click=${() => props.onShowOnboardingWelcome?.()}
                      >
                        Onboarding checklist
                      </button>`
                    : nothing}
                </td>
              </tr>`;
            })}
          </tbody>
        </table>
        ${members.length === 0 && !page?.loading && !page?.error
          ? html`<p class="adminbot-member-sheet__empty muted">
              ${page ? "No matching people." : "No lab members yet."}
            </p>`
          : nothing}
      </div>
      ${page
        ? html`<nav class="adminbot-form__actions" aria-label="Member pages">
            <span role="status"
              >${page.loading
                ? "Loading people…"
                : `Showing ${members.length ? page.offset + 1 : 0}–${page.offset + members.length} of ${page.total}`}</span
            >
            <button
              class="btn btn--sm"
              ?disabled=${page.loading || page.offset === 0}
              @click=${() =>
                props.onMemberListChange?.(page.filters, Math.max(0, page.offset - page.limit))}
            >
              Previous
            </button>
            <button
              class="btn btn--sm"
              ?disabled=${page.loading || page.offset + page.limit >= page.total}
              @click=${() => props.onMemberListChange?.(page.filters, page.offset + page.limit)}
            >
              Next
            </button>
          </nav>`
        : nothing}
      ${page?.error
        ? html`<div class="callout danger" role="alert">
            ${page.error}
            <button
              class="btn btn--sm"
              type="button"
              @click=${() => props.onMemberListChange?.(page.filters, page.offset)}
            >
              Try again
            </button>
          </div>`
        : nothing}
      ${repeat(
        members,
        (member) => member.id,
        (member, index) => {
          const rowEdit = memberRowEdit(member, props);
          if (rowEdit === "admin") {
            return renderMemberEditPopover(member, index, props);
          }
          // Roster rows leave out schedules (availability, time off), so the self editor draws
          // from the signed-in member's full record when it has one.
          const selfRecord = ownMember?.id === member.id ? { ...member, ...ownMember } : member;
          return rowEdit === "self"
            ? renderMemberSelfEditPopover(selfRecord, index, props)
            : nothing;
        },
      )}
      ${ownMemberOutsidePage && ownMember
        ? renderMemberSelfEditPopover(ownMember, "own", props)
        : nothing}
      ${props.mode === "admin" && props.onLoadRecentEdits
        ? members.map((member, index) => renderMemberEditsPopover(member, index, props))
        : nothing}
    </section>
  `;
}

/** Plain English for why two rows look like one person. */
const DUPLICATE_REASONS: Record<string, string> = {
  same_email: "same email address",
  same_slack_user_id: "same Slack account",
  same_name: "same name",
  name_contains: "one name is the other plus a middle name",
};
const DUPLICATE_PAGE_SIZE = 20;
type DuplicateView = { pairs: MemberDuplicatePair<AdminBotLabMember>[]; page: number };
const duplicateViews = new WeakMap<object, DuplicateView>(); // keyed by the pairs' source array

/** The fields this record has that the other one does not -- the half it would contribute. */
function contributedFields(candidate: AdminBotLabMember, other: AdminBotLabMember): string[] {
  const record = candidate as unknown as Record<string, unknown>;
  const compare = other as unknown as Record<string, unknown>;
  const filled = (value: unknown) =>
    Array.isArray(value) ? value.length > 0 : value !== undefined && value !== null && value !== "";
  return PROFILE_FIELDS.filter(
    (field) => filled(record[field.key]) && !filled(compare[field.key]),
  ).map((field) => t(field.labelKey));
}

/**
 * The same person, twice.
 *
 * The roster is written down two paths -- the Quick-Start survey and the Slack member export --
 * and neither knows about the other, so a person who arrived down both is two half-records under
 * two ids. Nothing here merges on its own: the panel says which pairs look like one person and
 * what each half would bring, and an admin says which record survives. Two people really can
 * share a name, and only a human knows which of these is that.
 */
/**
 * The rows the lab holds no address for, and the offer to clear them out.
 *
 * Computed here from the roster the page already has rather than fetched, so the count is visible
 * without pressing anything -- the panel is only worth its space when there is something in it,
 * and a panel that had to be asked before it could say "nothing" would always be on screen.
 *
 * Preview first, and the two presses are deliberately not the same button: the service and the
 * client both default to a dry run, and making "Preview" the wide one and "Delete" the narrow red
 * one keeps that default visible on the page too. What the preview adds over this count is the
 * `blocked` list -- the rows the purge will refuse, which this view cannot know about because
 * whether somebody holds a sign-in credential is not on the roster record.
 */
function renderMembersWithoutEmail(props: AdminBotProps, members: AdminBotLabMember[]) {
  if (props.mode !== "admin" || !props.onPurgeMembersWithoutEmail) {
    return nothing;
  }
  const addressless = members.filter(
    (member) =>
      !member.email?.trim() &&
      !member.calendar_email?.trim() &&
      !member.correspondence_email?.trim(),
  );
  if (addressless.length === 0) {
    return nothing;
  }
  return html`
    <section class="adminbot-panel" data-testid="members-without-email">
      <div class="card-title">${addressless.length} members with no email on file</div>
      <p class="card-sub">
        No address in any of the three fields, so AdminBot cannot write to them and they can never
        finish a profile. Usually import artefacts. Preview first — an account that can still be
        signed into is refused, and the preview is where it says so.
      </p>
      <p class="muted">${addressless.map((member) => member.name).join(", ")}</p>
      <div class="adminbot-form__actions">
        <button
          class="btn btn--sm"
          type="button"
          data-testid="members-without-email-preview"
          @click=${() => props.onPurgeMembersWithoutEmail?.(true)}
        >
          Preview
        </button>
        <button
          class="btn btn--sm danger"
          type="button"
          data-testid="members-without-email-purge"
          @click=${() => {
            if (
              globalThis.confirm?.(
                `Delete ${addressless.length} member${addressless.length === 1 ? "" : "s"} with no email on file?\n\n` +
                  `Anyone who can still sign in is kept and reported back. ` +
                  `Everyone else goes, along with the rows that named them.\n\nThis cannot be undone.`,
              )
            ) {
              props.onPurgeMembersWithoutEmail?.(false);
            }
          }}
        >
          Delete them
        </button>
      </div>
    </section>
  `;
}

function renderDuplicateMembers(props: AdminBotProps, members: AdminBotLabMember[]) {
  if (props.mode !== "admin" || !props.onMergeMembers || props.duplicatePairs === null) {
    return nothing;
  }
  const cached = duplicateViews.get(props.duplicatePairs ?? members);
  const view = cached ?? { pairs: props.duplicatePairs ?? findDuplicateMembers(members), page: 0 };
  if (!cached) {
    duplicateViews.set(props.duplicatePairs ?? members, view);
  }
  const { pairs } = view;
  if (pairs.length === 0) {
    return nothing;
  }
  const pageCount = Math.ceil(pairs.length / DUPLICATE_PAGE_SIZE);
  view.page = Math.min(view.page, pageCount - 1);
  const start = view.page * DUPLICATE_PAGE_SIZE;
  const shown = pairs.slice(start, start + DUPLICATE_PAGE_SIZE);
  const merge = (survivor: AdminBotLabMember, duplicate: AdminBotLabMember) => {
    if (
      !globalThis.confirm(
        `Merge "${duplicate.name}" (${duplicate.id}) into "${survivor.name}" (${survivor.id})?\n\n` +
          `${survivor.id} keeps its own answers and gains everything only ${duplicate.id} knows. ` +
          `Every paper, reimbursement and nudge that named ${duplicate.id} moves across, and ` +
          `${duplicate.id} is deleted.\n\nThis cannot be undone from here.`,
      )
    ) {
      return;
    }
    props.onMergeMembers?.(survivor.id, duplicate.id);
  };
  const side = (keep: AdminBotLabMember, drop: AdminBotLabMember) => {
    const brings = contributedFields(keep, drop);
    return html`
      <div class="adminbot-duplicate__side">
        <strong class="adminbot-duplicate__name">${keep.name}</strong>
        <span class="adminbot-duplicate__id">${keep.id}</span>
        <span class="adminbot-duplicate__brings">
          ${brings.length ? `Only here: ${brings.slice(0, 6).join(", ")}` : "Nothing unique"}
        </span>
        <button
          type="button"
          class="btn btn--sm"
          data-testid=${`member-merge-${keep.id}-${drop.id}`}
          @click=${() => merge(keep, drop)}
        >
          Keep this one
        </button>
      </div>
    `;
  };
  return html`
    <section class="adminbot-card adminbot-duplicates" data-testid="member-duplicates">
      <div class="card-title">Possible duplicate records</div>
      <!-- Folded: twenty pairs drawn open put three thousand pixels under the roster, on a page
           opened to find a person. The count stays in view, so nothing waiting is hidden. -->
      <details class="adminbot-fold adminbot-duplicates__fold">
        <summary>
          ${pairs.length === 1 ? "One pair looks" : `${pairs.length} pairs look`} like the same
          person recorded twice — review
        </summary>
        <div class="card-sub">
          Choose which record survives — it keeps its own answers and gains everything only the
          other one knows.
        </div>
        ${pageCount > 1
          ? html`<nav class="adminbot-form__actions" aria-label="Duplicate pair pages">
              <span>Showing ${start + 1}–${start + shown.length} of ${pairs.length} pairs</span>
              <button
                class="btn btn--sm"
                type="button"
                ?disabled=${view.page === 0}
                @click=${() => {
                  view.page -= 1;
                  props.onRerender?.();
                }}
              >
                Previous
              </button>
              <label>
                Page
                <input
                  class="input"
                  type="number"
                  min="1"
                  max=${pageCount}
                  .value=${String(view.page + 1)}
                  @change=${(event: Event) => {
                    const requested = Number((event.currentTarget as HTMLInputElement).value);
                    if (Number.isInteger(requested)) {
                      view.page = Math.max(0, Math.min(requested - 1, pageCount - 1));
                      props.onRerender?.();
                    }
                  }}
                />
                of ${pageCount}
              </label>
              <button
                class="btn btn--sm"
                type="button"
                ?disabled=${view.page + 1 >= pageCount}
                @click=${() => {
                  view.page += 1;
                  props.onRerender?.();
                }}
              >
                Next
              </button>
            </nav>`
          : nothing}
        <ul class="adminbot-duplicates__list">
          ${shown.map(
            (pair) => html`
              <li class="adminbot-duplicate">
                <span class="adminbot-duplicate__why">
                  ${pair.confidence === "high"
                    ? html`<span class="pill warn">Almost certainly one person</span>`
                    : html`<span class="pill">Looks like one person</span>`}
                  ${pair.reasons.map((reason) => DUPLICATE_REASONS[reason] ?? reason).join(" · ")}
                </span>
                <div class="adminbot-duplicate__sides">
                  ${side(pair.left, pair.right)} ${side(pair.right, pair.left)}
                </div>
              </li>
            `,
          )}
        </ul>
      </details>
    </section>
  `;
}

const INTERVIEW_INVITE_POPOVER_ID = "adminbot-interview-invite";

function renderMembers(props: AdminBotProps, members: AdminBotLabMember[]) {
  // A rare path, so it opens from the page's actions instead of sitting above the roster.
  const interviewInvite = html`<article
    class="adminbot-editor-card adminbot-popover"
    id=${INTERVIEW_INVITE_POPOVER_ID}
    popover
    @toggle=${(event: ToggleEvent) => {
      if (event.newState === "open") {
        (event.currentTarget as HTMLElement)
          .querySelector<InterviewInvite>("adminbot-interview-invite")
          ?.load();
      }
    }}
  >
    <button
      class="btn btn--sm adminbot-popover__close"
      type="button"
      popovertarget=${INTERVIEW_INVITE_POPOVER_ID}
      popovertargetaction="hide"
    >
      Close
    </button>
    <adminbot-interview-invite .members=${members}></adminbot-interview-invite>
  </article>`;
  const spreadsheet = renderMemberSpreadsheet(props, props.memberList?.rows ?? members);
  const requests = props.memberRequests
    ? { ...props.memberRequests, isAdmin: props.mode === "admin" }
    : undefined;
  // The spreadsheet is the single roster view for every mode: admins edit any row, members
  // edit their own row inline, everyone else reads. Adding a member is open to any signed-in
  // member, but only an admin's Add member writes the roster; anyone else's files a request.
  if (props.mode === "general") {
    return requests
      ? html`${interviewInvite}${renderMemberRequests(
          requests,
        )}${spreadsheet}${renderMemberRequestForm(requests)}`
      : html`${interviewInvite}${spreadsheet}`;
  }
  const reported = members.filter((member) => member.admission_results?.trim());
  const outcomes = props.mode === "admin" && reported.length
    ? html`<details data-testid="admission-results">
        <summary>Admission results · ${reported.length} reporting</summary>
        <dl>
          ${reported.map((member) => html`
            <dt>${member.name}</dt>
            <dd style="white-space:pre-wrap;overflow-wrap:anywhere">${member.admission_results}</dd>
          `)}
        </dl>
      </details>`
    : nothing;
  const fullRosterChecks =
    props.memberList && !props.rosterLoadedAt
      ? html`<section class="adminbot-panel" data-testid="member-roster-checks-on-demand">
          <div class="card-title">Roster-wide checks</div>
          <p class="card-sub">
            Check for possible duplicate records and members without an email when you need to
            review them. Loading these checks reads the full lab roster.
          </p>
          ${props.rosterError ? html`<p role="alert">${props.rosterError}</p>` : nothing}
          <button
            class="btn btn--sm"
            type="button"
            ?disabled=${props.rosterLoading}
            @click=${() => props.onLoadFullRoster?.()}
          >
            ${props.rosterLoading ? "Loading roster checks…" : "Load roster checks"}
          </button>
        </section>`
      : html`${props.memberList && props.rosterLoadedAt
          ? html`<p class="card-sub" role="status">
              Roster-wide checks completed for ${members.length} members. Findings appear below.
            </p>`
          : nothing}${outcomes}${renderDuplicateMembers(props, members)}${renderMembersWithoutEmail(
          props,
          members,
        )}`;
  return html`${interviewInvite}${requests
      ? renderMemberRequests(requests)
      : nothing}${spreadsheet}${fullRosterChecks}
    <div class="adminbot-editor-grid">
      <article class="adminbot-editor-card adminbot-popover" id="adminbot-add-member" popover>
        <button
          class="btn btn--sm adminbot-popover__close"
          type="button"
          popovertarget="adminbot-add-member"
          popovertargetaction="hide"
        >
          Close
        </button>
        <div class="card-title">Add member</div>
        <div class="card-sub">Create a roster entry and seed its privilege-derived access.</div>
        <form class="adminbot-form" @submit=${(event: Event) => submitMemberForm(event, props)}>
          ${renderMemberFormFields(undefined, props.standingMeetings)}
          <label class="adminbot-form__field adminbot-form__field--check">
            <input
              type="checkbox"
              name="startOnboarding"
              checked
              data-testid="member-form-onboard"
            />
            <span>Start their onboarding</span>
            <small
              >Composes the onboarding guide for their member type — the same mail the Onboarding
              tab sends from the roster. The standard full-member guide is sent as soon as you save;
              guides for other member types wait for approval in Pending Actions. Untick when the
              record is a backfill for somebody the lab has already onboarded.</small
            >
          </label>
          <div class="adminbot-form__field">
            <span>Slack groups for onboarding (optional)</span>
            ${props.onboardingSlackChannels?.channels
              ? renderMultiSelectField({
                  name: "slackChannels",
                  label: "Slack groups for onboarding",
                  placeholder: "Choose meeting or discussion channels",
                  options: props.onboardingSlackChannels.channels
                    .filter((name) => /^(meeting-|disc)/.test(name.replace(/^#/, "")))
                    .map((name) => name.replace(/^#/, ""))
                    .toSorted()
                    .map((value) => ({ value, label: `#${value}` })),
                  selected: new Set(),
                  rootClass: "adminbot-form__multi",
                  optionClass: "adminbot-form__multi-option",
                })
              : html`<button
                  type="button"
                  class="btn btn--sm"
                  ?disabled=${props.onboardingSlackChannels?.loading ||
                  !props.onLoadOnboardingSlackChannels}
                  @click=${props.onLoadOnboardingSlackChannels}
                >
                  ${props.onboardingSlackChannels?.loading
                    ? "Loading Slack channels…"
                    : "Load Slack channel options"}
                </button>`}
            ${props.onboardingSlackChannels?.error
              ? html`<small role="alert">${props.onboardingSlackChannels.error}</small>`
              : nothing}
            <small
              >Choose existing #meeting-* or #disc* channels. Invitations are part of the onboarding
              draft and only run after approval and execution.</small
            >
          </div>
          <div class="adminbot-form__actions">
            <button class="btn btn--sm primary" type="submit" ?disabled=${addingMember}>
              ${addingMember ? "Adding member…" : "Add member"}
            </button>
            ${addingMember
              ? html`<small role="status"
                  >Setting up access, rooms and onboarding. This can take up to a minute; the form
                  closes when it is done.</small
                >`
              : nothing}
          </div>
        </form>
      </article>
    </div> `;
}

function renderAddPaperCard(props: AdminBotProps, options: { governance: boolean }) {
  const viewer = signedInMember(props);
  return html`
    <article class="adminbot-editor-card adminbot-popover" id="adminbot-add-paper" popover>
      <button
        class="btn btn--sm adminbot-popover__close"
        type="button"
        popovertarget="adminbot-add-paper"
        popovertargetaction="hide"
      >
        Close
      </button>
      <div class="card-title">Add active paper</div>
      <div class="card-sub">
        ${options.governance
          ? "Create a PaperPublish record in the shared AdminBot ledger."
          : "File your own submission. You stay able to edit the papers you author."}
      </div>
      <form class="adminbot-form" @submit=${(event: Event) => submitPaperForm(event, props)}>
        <div class="form-grid adminbot-form__grid">
          <label class="adminbot-form__field"
            ><span>Paper id</span><input name="id" placeholder="paper-2026-example" required
          /></label>
          <label class="adminbot-form__field"
            ><span>Title</span><input name="title" required
          /></label>
          <label class="adminbot-form__field"
            ><span>Authors</span
            ><input
              name="authors"
              placeholder="Alice, Bob"
              .value=${options.governance ? "" : (viewer?.name ?? "")}
              required
          /></label>
          <label class="adminbot-form__field">
            <span>Current step</span>
            <select name="currentStep">
              ${paperSteps.map(
                (step) =>
                  html`<option value=${step}>${stepLabels[step] ?? friendly(step)}</option>`,
              )}
            </select>
          </label>
          <label class="adminbot-form__field"
            ><span>Overleaf edit URL</span><input name="overleafEditUrl" type="url"
          /></label>
          <label class="adminbot-form__field"
            ><span>Google Drive PDF</span><input name="googleDrivePdfUrl" type="url"
          /></label>
          <label class="adminbot-form__field"
            ><span>Conference</span><input name="conference" placeholder="NeurIPS 2026"
          /></label>
          <label class="adminbot-form__field"
            ><span>Topic</span><input name="topic" placeholder="World models"
          /></label>
          ${options.governance
            ? html`<label class="adminbot-form__field">
                <span>Reminder status</span>
                <select name="reminderStatus">
                  <option value="idle">Idle</option>
                  <option value="waiting_on_authors">Waiting on authors</option>
                  <option value="blocked">Blocked</option>
                  <option value="complete">Complete</option>
                </select>
              </label>`
            : nothing}
        </div>
        <div class="adminbot-form__actions">
          <button class="btn btn--sm primary" type="submit">Add paper</button>
        </div>
      </form>
    </article>
  `;
}

/** Open sheet, or null for the table. Module-level like my-work's, and reset by onExit. */
let paperGridState: PaperGridState | null = null;

export function resetAdminViewSessionState(): void {
  for (const timer of memberAutosaveTimers.values()) {
    clearTimeout(timer);
  }
  memberAutosaveTimers.clear();
  openedMemberEditors.clear();
  paperGridState = null;
  pendingView = null;
}
onViewSessionReset(resetAdminViewSessionState);

/**
 * Active Papers.
 *
 * The table is the page. Everything under it is a board that answers a narrower question than "how
 * is the lab doing" -- who is travelling, what is blocked, what the nudge sweep will send -- and
 * each is a question somebody arrives with already knowing they want it. Collapsed, they cost a
 * heading; open, they are exactly what they were. What they must not do is sit between an
 * administrator and the list they came to read, which is what six stacked cards used to do.
 */
function renderPapers(props: AdminBotProps, papers: AdminBotPaperRecord[]) {
  const rows = paperOverviewRows({
    papers,
    slots: props.paperSlotOverview ?? [],
    blockerCounts: openBlockerCounts(papers),
    stepLabel: (step) => stepLabels[step] ?? friendly(step),
    stepCount: paperSteps.length,
  });
  const canAdd = props.mode !== "general" || Boolean(props.signedInMemberId);
  const rerender = () => props.onRerender?.();

  // Active Papers lost this when the deck became a table: the button lived on the renderer that
  // used to draw every paper's card here, and went with it. Bulk link entry is the one job on
  // this page that a table of summaries cannot do, so it comes back as a header action.
  if (paperGridState && papers.length > PAPER_GRID_THRESHOLD) {
    return html`${renderPaperGrid({
      state: paperGridState,
      papers,
      onChange: rerender,
      slots: props.paperCycles,
      onLoadSlots: props.onLoadSlots,
      onSaveSlots: (writes) => {
        for (const write of writes) {
          props.onSaveSlot?.(write.paperId, write.slot, write.input);
        }
      },
      viewerName: signedInMember(props)?.name ?? "",
      onSaveAll: (inputs) => {
        if (!paperGridState) {
          return;
        }
        paperGridState.saving = true;
        // Diffed before the write: afterwards the record holds the new value and the old one is
        // gone, so "changed X from A to B" would no longer be answerable.
        const entries = diffForHistory(paperGridState, papers);
        const stranded = unsentSlotEdits(paperGridState, papers);
        paperGridState.history = recordHistory(entries);
        rerender();
        for (const input of inputs) {
          props.onSavePaper(input);
        }
        paperGridState.saving = false;
        clearSavedEdits(paperGridState, papers);
        paperGridState.notice = `Sent ${inputs.length} paper(s) · ${entries.length} change(s) logged.${
          stranded ? ` ${stranded} evidence cell(s) still loading — press Update again.` : ""
        }`;
        rerender();
      },
      onExit: () => {
        paperGridState = null;
        rerender();
      },
    })}`;
  }

  // The roster's member types, for the type filter. Built here rather than inside the table
  // because the table is folded out of papers and has no roster of its own -- an author link
  // carries an id, and this is what turns that id back into what the lab calls the person.
  const memberTypes = new Map(
    props.data.members.map((member) => [member.id, member.member_type] as const),
  );
  const table = renderPaperOverviewTable({
    rows,
    filter: props.paperFilter ?? EMPTY_PAPER_OVERVIEW_FILTER,
    onFilterChange: (filter) => props.onPaperFilter?.(filter),
    memberTypeOf: (memberId) => (memberId ? memberTypes.get(memberId) : undefined),
    // The row is a summary; the paper's own card is the detail. Not the edit popover -- that is a
    // form over the record's raw fields, where the card is the paper as everyone else reads it.
    onOpenPaper: (paperId) => props.onOpenPaperCard?.(paperId),
    stages: paperSteps.map((step) => ({
      value: step,
      label: stepLabels[step] ?? friendly(step),
    })),
    actions:
      papers.length > PAPER_GRID_THRESHOLD
        ? html`<button
            type="button"
            class="btn btn--sm"
            data-testid="papers-open-grid"
            @click=${() => {
              paperGridState = emptyPaperGridState();
              rerender();
            }}
          >
            Fill in as a spreadsheet (${papers.length})
          </button>`
        : nothing,
  });
  if (props.mode === "general") {
    return html`${table} ${canAdd ? renderAddPaperCard(props, { governance: false }) : nothing}`;
  }
  // A board with nothing in it is not drawn, and with no papers at all the table becomes one line.
  // Add paper is the header button; its form is a popover, so it needs no fold of its own.
  return html`
    ${papers.length
      ? board(`Active papers (${papers.length})`, table)
      : html`<p class="paper-overview__none" data-testid="paper-overview-none">
          ${t("paperOverview.empty")}
        </p>`}
    ${board(t("paperOverview.details.preRegistration"), renderPreRegistrationBoard(papers, props))}
    ${board(t("paperOverview.details.travel"), renderTravelBoard(props))}
    ${board(t("paperOverview.details.blockers"), renderBlockers(props, papers))}
    ${board(t("paperOverview.details.nextSteps"), renderNextSteps(props, papers))}
    ${props.data.nudges.length
      ? board(t("paperOverview.details.nudges"), renderNudges(props.data, more(props, "nudges")))
      : nothing}
    ${props.paperNudge
      ? board("Chase authors (whole lab)", renderPaperNudge(props.paperNudge), {
          open: props.paperNudge.nudgeBatches !== null,
        })
      : nothing}
    ${renderAddPaperCard(props, { governance: true })}
  `;
}

/**
 * One board under the table. Closed on arrival unless asked otherwise; a board that renders
 * nothing is absent.
 *
 * `open` exists for the papers table itself, which is the page rather than a detail under it. It
 * gets the same disclosure so a reader who has come for one of the boards below can fold a
 * hundred-row table out of the way, but it arrives open, because a tab whose whole subject is
 * hidden until you click is a tab that looks broken.
 */
function board(label: string, content: unknown, options: { open?: boolean } = {}) {
  if (content === nothing) {
    return nothing;
  }
  return html`
    <details class="paper-overview__board adminbot-fold" ?open=${options.open ?? false}>
      <summary class="paper-overview__board-summary">${label}</summary>
      <div class="paper-overview__board-body">${content}</div>
    </details>
  `;
}

/** Open blockers per paper, which the table's Outstanding column counts. */
function openBlockerCounts(papers: readonly AdminBotPaperRecord[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const row of openBlockers(papers)) {
    counts.set(row.paperId, (counts.get(row.paperId) ?? 0) + 1);
  }
  return counts;
}

/**
 * Records the in-app alert and copies the message in one gesture.
 *
 * The write is internal -- a flag on the paper the member already owns, which the same app reads
 * back -- so it needs no approval gate. The copy stays because the bell is a reminder, not a
 * conversation: the admin usually wants to say the same thing wherever the lab actually talks.
 */
function sendNudge(
  event: Event,
  props: AdminBotProps,
  paper: AdminBotPaperRecord,
  headline: string,
  message: string,
) {
  // From the roster, not from the login form's name field: that one holds what someone typed
  // while signing up, which is empty for every already-registered admin.
  const self = props.data.members.find((member) => member.id === props.signedInMemberId);
  const by = self?.name?.trim() || "An admin";
  props.onSavePaper(nudgeSaveInput(paper, headline, by));
  copyNudge(event, message);
}

/**
 * Puts the composed nudge on the clipboard so an admin can paste it into Slack or mail.
 *
 * Deliberately not a send. Delivering a nudge is an external effect, so it belongs in the
 * propose -> approve -> execute -> audit pipeline (`paper_publish.nudge_author`), not in a
 * button that fires from a browser. Copying keeps this surface read-only while still saving the
 * admin from writing the message themselves.
 */
function copyNudge(event: Event, message: string) {
  const button = event.currentTarget as HTMLButtonElement | null;
  void navigator.clipboard
    ?.writeText(message)
    .then(() => {
      if (!button) {
        return;
      }
      const original = button.textContent ?? "";
      button.textContent = "Copied";
      window.setTimeout(() => {
        button.textContent = original;
      }, 1500);
    })
    .catch(() => {
      // A clipboard the browser refuses is not worth an error dialog; the message is also on the
      // button's title attribute, so it stays reachable by hover.
    });
}

/**
 * Registration at a glance: how many papers, how many are aimed somewhere, how confident.
 *
 * Four numbers rather than a chart. The question an admin has walking past this page is "how much
 * is in flight and how much of it is real", and a chart takes longer to read than that deserves.
 */

/**
 * The venue table, as close to the spreadsheet it replaces as a web page gets.
 *
 * Four columns -- title, venue, authors, Overleaf -- one row per paper, sorted by how ready it is.
 * An earlier version grouped rows under a heading per venue, which read as a dashboard and had
 * two faults the sheet does not: a paper aimed at two venues appeared twice, and the venue moved
 * out of the row so you could not scan the column. One row per paper, venue in a cell.
 *
 * Sorted highest-confidence first, matching the sheet's own rule -- "from most ready" -- because
 * the top of this list is the answer to "what is actually going in".
 */
/**
 * Who is travelling, by conference.
 *
 * Its own card rather than a line on the pre-registration table, because it answers a different
 * question at a different time: that table is about work going out, this is about people going
 * somewhere. Green, so it reads as settled rather than as something outstanding.
 *
 * Names, not counts. A number tells an admin how many flights to expect; the trip is planned
 * from the list. `unknown` stays visible next to it because those are the people the nudge sweep
 * is still chasing, and folding them into "not going" would make the lab look decided when it is
 * only unasked.
 */
/**
 * Who is going to each conference the lab has an accepted paper at.
 *
 * The roster is computed by the service rather than reassembled here from per-paper counts, which
 * is what this board used to do. Two things that costs: a conference is `accepted_venue` *and*
 * year, so two years of EMNLP were one row and a lab that goes every year could never read it; and
 * a per-paper count of unanswered rows cannot say *who* has not answered, which is the only thing
 * a reader can act on. The service walks every accepted paper's author list, so an unanswered
 * person is a name here rather than a number.
 *
 * Everyone appears, not just the people who said yes -- the answer a reader needs before booking
 * anything is which of these names are still question marks.
 */
/**
 * Whether a conference belongs to a year that has finished.
 *
 * A year, not a date, because a year is all the roster has: it is keyed on `accepted_venue` and
 * `accepted_year`, and nothing upstream records when the event itself runs. That makes the only
 * honest cut a whole year that is over. A conference in the current year stays on the board even
 * once it has been and gone -- inferring a month from the venue name would hide travel people are
 * still filing reimbursements and trip reports against, and being a few months too generous costs
 * a reader one extra row where guessing wrong costs them the row they needed.
 */
function isPastConference(conference: ConferenceRoster, now: Date): boolean {
  return conference.year < now.getFullYear();
}

function renderTravelBoard(props: AdminBotProps) {
  const conferences = props.data.conferenceRosters ?? [];
  if (conferences.length === 0) {
    return nothing;
  }
  // The service sorts by year descending, so partitioning here keeps both lists in its order.
  const now = new Date();
  const current = conferences.filter((conference) => !isPastConference(conference, now));
  const past = conferences.filter((conference) => isPastConference(conference, now));
  return html`
    <article class="travel-board" data-testid="travel-board">
      ${current.length === 0
        ? html`<p class="travel-board__empty" data-testid="travel-board-current-empty">
            Nothing accepted for this year yet.
          </p>`
        : current.map((conference) => renderTravelConference(conference))}
      ${past.length === 0
        ? nothing
        : html`
            <details class="travel-board__past">
              <summary class="travel-board__past-summary">
                Past conferences (${past.length})
              </summary>
              <div class="travel-board__past-body" data-testid="travel-board-past">
                ${past.map((conference) => renderTravelConference(conference))}
              </div>
            </details>
          `}
    </article>
  `;
}

const TRAVEL_ATTENDING_LABELS: Record<string, string> = {
  yes: "Going",
  no: "Not going",
  unknown: "No answer yet",
};

function renderTravelConference(conference: ConferenceRoster) {
  return html`
    <section class="travel-board__venue" data-testid=${`travel-board-conference-${conference.key}`}>
      <div class="travel-board__head">
        <strong>${conference.label}</strong>
        <span class="travel-board__count">
          ${conference.going_count} going · ${conference.paper_count}
          paper${conference.paper_count === 1 ? "" : "s"}
          ${conference.unanswered_count > 0
            ? html`·
                <span class="travel-board__open">${conference.unanswered_count} not answered</span>`
            : nothing}
        </span>
      </div>
      ${conference.people.length === 0
        ? html`<p class="travel-board__empty">Nobody on the papers here yet.</p>`
        : html`<ul class="travel-board__people">
            ${conference.people.map(
              (person) => html`
                <li
                  class=${`travel-board__person travel-board__person--${person.attending}`}
                  data-testid=${`travel-board-person-${conference.key}-${person.attendee_key}`}
                >
                  <span class="travel-board__name">${person.name}</span>
                  <span class="travel-board__state"
                    >${TRAVEL_ATTENDING_LABELS[person.attending]}</span
                  >
                  <span class="travel-board__papers"
                    >${person.papers.map((entry) => entry.title).join(" · ")}</span
                  >
                </li>
              `,
            )}
          </ul>`}
      ${conference.papers_awaiting.length > 0
        ? html`<p class="travel-board__awaiting">
            Still waiting on:
            ${conference.papers_awaiting
              .map((paper) => `${paper.title} (${paper.unanswered})`)
              .join(", ")}
          </p>`
        : nothing}
    </section>
  `;
}

/**
 * One Overleaf column's cell: the link, or the em dash that says the field is empty.
 *
 * The link keeps its own word rather than a bare "Open" repeated down two columns -- a screen
 * reader's list of links is read out of the table, where "Open, Open, Open" names nothing.
 */
function overleafCell(url: string | undefined, label: string) {
  return url
    ? html`<a href=${url} target="_blank" rel="noreferrer noopener">${label}</a>`
    : html`<span class="venue-table__missing">—</span>`;
}

/**
 * The Overleaf link coauthors write in, or empty.
 *
 * Trimmed rather than `??`, matching the cell below: a stored empty string is a blank field, and
 * counting it as an answer is what put a link to nowhere in a column that has its own "—".
 */
function preregEditUrl(paper: AdminBotPaperRecord): string {
  return paper.artifacts?.overleaf_edit_url?.trim() ?? "";
}

/**
 * The read-only Overleaf link, or empty.
 *
 * Its own column and its own ordering rather than "has any Overleaf link at all", because the two
 * are different gaps with different fixes: an author who never pasted the edit link has to be
 * chased, while a missing view link is what stops an admin sending the draft to somebody outside
 * the project.
 */
function preregViewUrl(paper: AdminBotPaperRecord): string {
  return paper.artifacts?.overleaf_view_url?.trim() ?? "";
}

type PreregRow = { paper: AdminBotPaperRecord; targets: VenueTarget[] };

/** How ready this paper's best target says it is. The board's original ordering. */
function preregReadiness(row: PreregRow): number {
  return row.targets[0]?.confidence ?? 0;
}

/**
 * Days until the soonest deadline this paper is aimed at.
 *
 * The soonest rather than the first listed, because a paper aimed at two venues is due when the
 * earlier one is due -- ordering it by the later deadline would file the most urgent rows on the
 * board halfway down it. A target matching no card on the board has no deadline here and sorts
 * last, which is right: "Other" is the one venue with no one date.
 */
function preregDeadlineDays(row: PreregRow, venues: readonly PreRegistrationVenue[]): number {
  const days = row.targets
    .map((target) => venues.find((venue) => venueTargetMatches(target, venue.venue_id))?.deadline)
    .map((deadline) => (deadline ? daysUntil(deadline) : undefined))
    .filter((value): value is number => value !== undefined);
  return days.length ? Math.min(...days) : Number.POSITIVE_INFINITY;
}

/**
 * Every ordering falls back to readiness rather than to nothing.
 *
 * Two papers tied on the chosen key are still not interchangeable to a reader, and leaving their
 * order to the input means it changes as papers are edited -- a table that reshuffles rows nobody
 * touched is one people stop trusting.
 */
function preregComparator(
  sort: PreregSort,
  venues: readonly PreRegistrationVenue[],
): (left: PreregRow, right: PreregRow) => number {
  const byReadiness = (left: PreregRow, right: PreregRow) =>
    preregReadiness(right) - preregReadiness(left) ||
    left.paper.title.localeCompare(right.paper.title);
  if (sort === "title") {
    return (left, right) => left.paper.title.localeCompare(right.paper.title);
  }
  if (sort === "deadline") {
    return (left, right) =>
      preregDeadlineDays(left, venues) - preregDeadlineDays(right, venues) ||
      byReadiness(left, right);
  }
  // Missing first, for both link columns. The useful question they answer is not "who has one"
  // but "who still does not", and a row with no edit link is one the admins cannot use.
  if (sort === "editLink" || sort === "viewLink") {
    const link = sort === "editLink" ? preregEditUrl : preregViewUrl;
    return (left, right) =>
      (link(left.paper) ? 1 : 0) - (link(right.paper) ? 1 : 0) || byReadiness(left, right);
  }
  return byReadiness;
}

/**
 * The chosen ordering, reversed on request.
 *
 * Negating the comparator rather than giving each key its own descending variant: every ordering
 * here already has a natural direction (readiest first, soonest first, missing links first), and
 * "reverse" means the opposite of whatever is on screen. Flipping the tie-breaks with it is
 * deliberate -- a reversed list whose ties stayed put reads as sorted wrong rather than reversed.
 */
function preregOrdering(
  sort: PreregSort,
  reversed: boolean,
  venues: readonly PreRegistrationVenue[],
): (left: PreregRow, right: PreregRow) => number {
  const compare = preregComparator(sort, venues);
  return reversed ? (left, right) => -compare(left, right) : compare;
}

const PREREG_SORT_LABELS: ReadonlyArray<readonly [PreregSort, string]> = [
  ["readiness", "Most ready"],
  ["deadline", "Deadline"],
  ["title", "Title"],
  ["editLink", "Edit link"],
  ["viewLink", "View link"],
];

/** The thresholds worth offering: everything, the even-odds half, and what is nearly certain. */
const PREREG_CONFIDENCE_CHOICES: ReadonlyArray<readonly [number, string]> = [
  [0, "Any"],
  [50, "50%+"],
  [75, "75%+"],
];

function renderPreRegistrationBoard(papers: AdminBotPaperRecord[], props: AdminBotProps) {
  // Every venue still live, which means "results are not out yet" rather than "submission is not
  // closed yet" -- and includes venues papers are aimed at beyond the three the picker offers.
  // See openPreRegistrationVenues.
  const venues = openPreRegistrationVenues(papers);

  // No live venue, or no paper aimed at one: the board has nothing to show, so it is not drawn.
  const registered = papers.some((paper) =>
    effectiveVenueTargets(paper).some((target) =>
      venues.some((venue) => venueTargetMatches(target, venue.venue_id)),
    ),
  );
  if (venues.length === 0 || !registered) {
    return nothing;
  }

  // Filtering to one venue changes what "most ready" means: ranked by the odds on *that* venue,
  // and papers not aimed at it drop out entirely rather than sorting to the bottom. That is the
  // question an admin has three weeks out -- "what is going to ICLR" -- not "rank everything".
  const filter = props.venueFilter ?? "";
  const sort = props.preregSort ?? "readiness";
  const reversed = props.preregSortReversed ?? false;
  const minConfidence = props.preregMinConfidence ?? 0;
  const missingEditOnly = props.preregMissingEdit ?? false;
  const open = new Set(filter ? [filter] : venues.map((venue) => venue.venue_id));
  const rows = papers
    .map((paper) => ({
      paper,
      // Matched on the venue rather than the id string. Two id spaces write this field -- the
      // pre-registration dialog writes the board's own ids, while Add a project and the card's
      // target picker write venue-catalog ids with the year in the label -- so a string test
      // silently dropped every paper registered through the second one. A paper reading
      // "PRE-REGISTERED 50% ICLR 2027" on its own card was absent from the ICLR board.
      targets: effectiveVenueTargets(paper).filter((target) =>
        [...open].some((venueId) => venueTargetMatches(target, venueId)),
      ),
    }))
    .filter((row) => row.targets.length > 0)
    // `targets` is already confidence-descending (see effectiveVenueTargets), so the first one is
    // this paper's best shot and is what the threshold asks about.
    .filter((row) => (row.targets[0]?.confidence ?? 0) >= minConfidence)
    .filter((row) => !missingEditOnly || !preregEditUrl(row.paper))
    .toSorted(preregOrdering(sort, reversed, venues));

  return html`
    <article class="adminbot-editor-card venue-table-card" data-testid="prereg-board">
      <div class="venue-table__head">
        <div class="card-title">Upcoming pre-registration</div>
        <div class="venue-table__filters">
          <button
            type="button"
            class="venue-table__filter ${filter === "" ? "is-on" : ""}"
            @click=${() => props.onVenueFilter?.("")}
          >
            All venues
          </button>
          ${venues.map(
            (venue) =>
              html`<button
                type="button"
                class="venue-table__filter ${filter === venue.venue_id ? "is-on" : ""}"
                data-testid=${`venue-filter-${venue.venue_id}`}
                @click=${() => props.onVenueFilter?.(venue.venue_id)}
              >
                ${venue.label}
                <span class="venue-table__days"
                  >${venue.awaiting_results
                    ? "awaiting results"
                    : `${daysUntil(venue.deadline)}d`}</span
                >
              </button>`,
          )}
        </div>
        <div class="venue-table__controls">
          <div class="blockers__sort" data-testid="prereg-sort">
            <span>Sort by</span>
            ${PREREG_SORT_LABELS.map(
              ([key, label]) =>
                html`<button
                  type="button"
                  class=${`btn btn--sm ${sort === key ? "primary" : ""}`}
                  data-testid=${`prereg-sort-${key}`}
                  aria-pressed=${sort === key}
                  @click=${() => props.onPreregSort?.(key)}
                >
                  ${label}
                </button>`,
            )}
            <button
              type="button"
              class=${`btn btn--sm ${reversed ? "primary" : ""}`}
              data-testid="prereg-sort-reverse"
              aria-pressed=${reversed}
              @click=${() => props.onPreregSortReversed?.(!reversed)}
            >
              Reverse
            </button>
          </div>
          <div class="blockers__sort" data-testid="prereg-confidence">
            <span>Confidence</span>
            ${PREREG_CONFIDENCE_CHOICES.map(
              ([value, label]) =>
                html`<button
                  type="button"
                  class=${`btn btn--sm ${minConfidence === value ? "primary" : ""}`}
                  data-testid=${`prereg-confidence-${value}`}
                  aria-pressed=${minConfidence === value}
                  @click=${() => props.onPreregMinConfidence?.(value)}
                >
                  ${label}
                </button>`,
            )}
          </div>
          <button
            type="button"
            class=${`btn btn--sm ${missingEditOnly ? "primary" : ""}`}
            data-testid="prereg-missing-edit"
            aria-pressed=${missingEditOnly}
            @click=${() => props.onPreregMissingEdit?.(!missingEditOnly)}
          >
            Missing edit link
          </button>
        </div>
      </div>
      ${rows.length === 0
        ? // An empty board and an empty *filter* are different answers, and saying the first when
          // the second is true reads as "the lab has registered nothing" to someone who has simply
          // narrowed the view and forgotten. With nothing registered the board is not drawn.
          html`<p class="venue-table__empty" data-testid="prereg-empty">
            No pre-registered paper matches these filters.
          </p>`
        : html`
            <div class="venue-table__scroll">
              <table class="venue-table">
                <thead>
                  <tr>
                    <th scope="col">Title</th>
                    <th scope="col">Venue</th>
                    <th scope="col">Authors</th>
                    <th scope="col">Overleaf (edit)</th>
                    <th scope="col">Overleaf (view)</th>
                  </tr>
                </thead>
                <tbody>
                  ${rows.map(({ paper, targets }) => {
                    // A column each, not one cell holding whichever came first. They are two
                    // different things -- the project coauthors write in, and the read-only link
                    // you send someone you are not adding to the project -- so which one a paper
                    // is missing is itself worth reading down the column.
                    // Trimmed, not `??`: a stored empty string is a blank field, and taking it as
                    // an answer showed a link to nowhere in a column that has its own "—".
                    const editUrl = paper.artifacts?.overleaf_edit_url?.trim();
                    const viewUrl = paper.artifacts?.overleaf_view_url?.trim();
                    return html`<tr>
                      <td class="venue-table__title">${paper.title}</td>
                      <td class="venue-table__venue">
                        ${targets.map(
                          (target) =>
                            html`<span class="venue-table__target"
                              ><strong>${target.confidence}%</strong> ${target.label}</span
                            >`,
                        )}
                      </td>
                      <td class="venue-table__authors">${(paper.authors ?? []).join(", ")}</td>
                      <td class="venue-table__link">${overleafCell(editUrl, "Edit")}</td>
                      <td class="venue-table__link">${overleafCell(viewUrl, "View")}</td>
                    </tr>`;
                  })}
                </tbody>
              </table>
            </div>
          `}
    </article>
  `;
}

/**
 * Reported blockers: what is open, and what has already been dealt with.
 *
 * Sorting is the point of the open list. A chat thread of "what is holding this up" cannot be
 * triaged, but a list grouped by stage can -- five papers stuck at Submission is a systemic
 * problem, five stuck at different stages is five conversations. Age sits alongside it because the
 * oldest report is usually the real one.
 *
 * Resolving moves a row into history rather than deleting it, and history offers Recover, so a
 * misclick costs one click instead of asking the reporter to type it all again.
 */
function renderBlockerRow(
  props: AdminBotProps,
  papers: readonly AdminBotPaperRecord[],
  row: BlockerRow,
  self: string,
) {
  const paper = papers.find((candidate) => candidate.id === row.paperId);
  const days = blockerAgeDays(row.at);
  const resolved = Boolean(row.resolved_at);
  return html`
    <details class=${`blocker ${resolved ? "blocker--resolved" : ""}`}>
      <summary class="blocker__row">
        <span class="blocker__stage">${stepLabels[row.stage] ?? row.stage}</span>
        <span class="blocker__title">${row.title}</span>
        <span class="blocker__paper">${row.paperTitle}</span>
        <span class="blocker__by">${row.by || "unknown"}</span>
        <span class="blocker__age">
          ${days === undefined ? "" : days === 0 ? "today" : `${days}d`}
        </span>
      </summary>
      <div class="blocker__body">
        <p class="blocker__note">${row.note || "No further detail given."}</p>
        <div class="blocker__actions">
          ${resolved
            ? nothing
            : html`
                <form
                  class="blocker__reply"
                  @submit=${(event: SubmitEvent) => {
                    event.preventDefault();
                    const form = event.currentTarget as HTMLFormElement;
                    const message = String(new FormData(form).get("reply") ?? "").trim();
                    if (!message || !paper) {
                      return;
                    }
                    props.onSavePaper({
                      id: paper.id,
                      title: paper.title,
                      authors: paper.authors ?? [],
                      currentStep: paper.current_step as AdminBotPaperStep,
                      ...notifyFields(paper, "blocker_reply", row.title, self, new Date(), message),
                    });
                    form.reset();
                  }}
                >
                  <textarea
                    class="input blocker__reply-text"
                    name="reply"
                    rows="2"
                    placeholder=${`Reply to ${row.by || "the reporter"} — they get this as a notification`}
                    data-testid=${`blocker-reply-${row.paperId}`}
                  ></textarea>
                  <button
                    type="submit"
                    class="btn btn--sm"
                    data-testid=${`blocker-send-${row.paperId}`}
                  >
                    Send
                  </button>
                </form>
              `}
          ${resolved
            ? html`
                <span class="blocker__resolved-by">
                  Solved${row.resolved_by ? ` by ${row.resolved_by}` : ""}
                </span>
                <button
                  type="button"
                  class="btn btn--sm"
                  data-testid=${`blocker-recover-${row.paperId}`}
                  @click=${() => {
                    if (paper) {
                      props.onSavePaper({
                        ...recoverBlockerInput(paper, row.at),
                        ...notifyFields(paper, "blocker_reopened", row.title, self),
                      });
                    }
                  }}
                >
                  Recover
                </button>
              `
            : html`
                <button
                  type="button"
                  class="btn btn--sm primary"
                  data-testid=${`blocker-solve-${row.paperId}`}
                  @click=${() => {
                    if (paper) {
                      // One write, not two: the reporter learns it was closed at the same moment
                      // it closes, and a single upsert cannot half-apply.
                      props.onSavePaper({
                        ...resolveBlockerInput(paper, row.at, self),
                        ...notifyFields(paper, "blocker_solved", row.title, self),
                      });
                    }
                  }}
                >
                  Mark as solved
                </button>
              `}
        </div>
      </div>
    </details>
  `;
}

function renderBlockers(props: AdminBotProps, papers: AdminBotPaperRecord[]) {
  const open = openBlockers(papers);
  const solved = resolvedBlockers(papers);
  const self =
    props.data.members.find((member) => member.id === props.signedInMemberId)?.name?.trim() ?? "";

  if (open.length === 0 && solved.length === 0) {
    return nothing;
  }

  const sort = props.blockerSort ?? "stage";
  const sorted = [...open].sort((left, right) => {
    if (sort === "age") {
      return (left.at || "").localeCompare(right.at || "");
    }
    if (sort === "paper") {
      return left.paperTitle.localeCompare(right.paperTitle);
    }
    return (
      paperSteps.indexOf(left.stage as AdminBotPaperStep) -
        paperSteps.indexOf(right.stage as AdminBotPaperStep) ||
      left.paperTitle.localeCompare(right.paperTitle)
    );
  });

  return html`
    <article class="adminbot-editor-card">
      <div class="card-title">Reported blockers</div>
      <div class="card-sub">
        ${open.length} open. Click one to read the full report and mark it solved.
      </div>
      <div class="blockers__bar">
        <details class="blockers__history">
          <summary class="blockers__history-summary">
            History${solved.length > 0 ? ` (${solved.length})` : ""}
          </summary>
          <div class="blockers" data-testid="blockers-history">
            ${solved.length === 0
              ? html`<p class="blockers__empty">Nothing solved yet.</p>`
              : solved.map((row) => renderBlockerRow(props, papers, row, self))}
          </div>
        </details>
        <div class="blockers__sort">
          <span>Sort by</span>
          ${(["stage", "age", "paper"] as const satisfies readonly BlockerSort[]).map(
            (key) => html`
              <button
                type="button"
                class=${`btn btn--sm ${sort === key ? "primary" : ""}`}
                data-testid=${`blocker-sort-${key}`}
                @click=${() => props.onBlockerSort?.(key)}
              >
                ${key === "stage" ? "Stage" : key === "age" ? "Oldest first" : "Paper"}
              </button>
            `,
          )}
        </div>
      </div>
      <div class="blockers" data-testid="blockers-open">
        ${sorted.length === 0
          ? html`<p class="blockers__empty">Nothing open — everything reported has been solved.</p>`
          : sorted.map((row) => renderBlockerRow(props, papers, row, self))}
      </div>
    </article>
  `;
}

// The dependency-based counterpart to renderNudges. That one answers "who is late"; this one
// answers "what is next and who owns it", which is knowable the moment a step completes rather
// than three business days later.
//
// Reads the server's slot overview, not the paper's `artifacts` blob. It used to recompute the
// answer in the browser from that blob, which made this the second engine answering a question
// `paper_slots` already answers -- and the two disagreed whenever the backfill had not run, this
// view reporting a paper well along while its own card read 0 of 22. One table, one answer.
/**
 * The registry is keyed by a union; `missing_slots` arrives as plain strings off the wire. A
 * lookup that can miss is the honest shape -- a slot the server knows and this build does not is
 * a version skew, and it should render as nothing rather than crash the list.
 */
function slotDefinition(slot: string): AdminBotPaperSlotDefinition | undefined {
  return (adminBotPaperSlotRegistry as Record<string, AdminBotPaperSlotDefinition | undefined>)[
    slot
  ];
}

const NEXT_STEP_OWNER_LABELS: Record<string, string> = {
  first_author: "the first author",
  coauthors: "the coauthors",
  pi: "the PI",
  admin: "an admin",
};

/** The sentence an admin pastes into Slack. Named for the slot, so it says what to actually do. */
function nextStepNudgeMessage(
  paper: AdminBotPaperRecord,
  row: PaperSlotOverviewRow,
  label: string,
  waitingOn: string,
): string {
  const deadline = paper.deadline ? ` (deadline ${paper.deadline})` : "";
  return `"${paper.title}"${deadline} is waiting on ${waitingOn} for: ${label}. ${row.provided_count} of ${row.required_count} fields are in.`;
}

function renderNextSteps(props: AdminBotProps, papers: AdminBotPaperRecord[]) {
  const byId = new Map(papers.map((paper) => [paper.id, paper]));
  const rows = (props.paperSlotOverview ?? [])
    .filter((row) => !row.dormant && !row.closed && byId.has(row.paper_id))
    .map((row) => ({
      row,
      paper: byId.get(row.paper_id) as AdminBotPaperRecord,
    }));

  if (rows.length === 0) {
    return nothing;
  }

  return html`
    <div class="adminbot-next-list">
      ${rows.map(({ row, paper }) => {
        const open = row.missing_slots.filter((slot) => slotDefinition(slot) !== undefined);
        const first = open[0];
        if (!first) {
          return html`<article class="adminbot-next adminbot-next--done">
            <strong>${paper.title}</strong>
            <span class="adminbot-next__waiting">Finished</span>
          </article>`;
        }
        const definition = slotDefinition(first);
        if (!definition) {
          return nothing;
        }
        // The PI's yes is the one approval in the graph, so it reads differently from work.
        const isApproval = definition.owner === "pi";
        const waitingOn = NEXT_STEP_OWNER_LABELS[definition.owner] ?? definition.owner;
        const alsoOpen = open.slice(1, 4).map((slot) => slotDefinition(slot)?.label ?? slot);
        const message = nextStepNudgeMessage(paper, row, definition.label, waitingOn);
        return html`
          <article class="adminbot-next ${isApproval ? "adminbot-next--approval" : ""}">
            <div class="adminbot-next__head">
              <strong>${paper.title}</strong>
              <span class="adminbot-next__waiting">
                ${isApproval ? "Approval from" : "Waiting on"} ${waitingOn}
              </span>
            </div>
            <div class="adminbot-next__step">
              ${definition.label}${definition.gates
                ? html`<span class="adminbot-next__why">
                    — unblocks ${definition.gates.replace(/_/gu, " ")}</span
                  >`
                : nothing}
            </div>
            ${alsoOpen.length > 0
              ? html`<div class="adminbot-next__also">Also open: ${alsoOpen.join(", ")}</div>`
              : nothing}
            <div class="adminbot-next__also">
              ${row.provided_count} of ${row.required_count} provided
            </div>
            <div class="adminbot-next__actions">
              <button
                type="button"
                class="btn btn--sm"
                data-testid=${`nudge-${paper.id}`}
                title=${message}
                @click=${(event: Event) =>
                  sendNudge(event, props, paper, definition.label, message)}
              >
                Nudge ${waitingOn}
              </button>
            </div>
          </article>
        `;
      })}
    </div>
  `;
}

function announceChannelHasContact(
  member: AdminBotLabMember,
  channel: MemberNudgeChannel,
): boolean {
  return channel === "slack" ? Boolean(member.slack_user_id) : Boolean(member.email);
}

const RECIPIENT_PAGE_SIZE = 50;
type RecipientFilters = {
  search: string;
  status: string;
  branch: string;
  privilege: string;
  project: string;
  conference: string;
};
type RecipientView = { filters: RecipientFilters; page: number };
const recipientViews = new WeakMap<AdminBotDashboardData, RecipientView>();

function recipientView(data: AdminBotDashboardData): RecipientView {
  let view = recipientViews.get(data);
  if (!view) {
    view = {
      filters: { search: "", status: "", branch: "", privilege: "", project: "", conference: "" },
      page: 0,
    };
    recipientViews.set(data, view);
  }
  return view;
}

function filterAnnouncementRecipients(event: Event, props: AdminBotProps): void {
  const form = event.currentTarget;
  if (!(form instanceof HTMLFormElement)) return;
  const data = new FormData(form);
  const view = recipientView(props.data);
  view.filters = {
    search: getFormValue(data, "search"),
    status: getFormValue(data, "status"),
    branch: getFormValue(data, "branch"),
    privilege: getFormValue(data, "privilege"),
    project: getFormValue(data, "project"),
    conference: getFormValue(data, "conference"),
  };
  view.page = 0;
  props.onRerender?.();
}

// Adds the current page's selectable rows to the existing selection. Earlier pages stay picked.
function selectAllVisibleRecipients(event: Event, props: AdminBotProps): void {
  const button = event.currentTarget;
  if (!(button instanceof HTMLElement)) {
    return;
  }
  const sheet = button.closest<HTMLElement>(".adminbot-nudge-recipients");
  if (!sheet) {
    return;
  }
  const visibleIds = [...sheet.querySelectorAll<HTMLTableRowElement>("tbody tr")]
    .filter((row) => !row.querySelector<HTMLInputElement>('input[type="checkbox"]')?.disabled)
    .map((row) => row.dataset.memberId)
    .filter((id): id is string => Boolean(id));
  props.onNudgeSetRecipients([...new Set([...props.memberNudge.selectedMemberIds, ...visibleIds])]);
}

// LinkedIn membership cannot be observed (LinkedIn has no API that reports whether a person
// follows or works at an organization), so "hasn't joined" means the member has not marked the
// checklist step done on their welcome screen.
function hasCompletedOnboardingStep(member: AdminBotLabMember, stepId: string): boolean {
  return (member.onboarding?.steps ?? []).some(
    (step) => step.id === stepId && step.status === "complete",
  );
}

// Additive, like selectAllVisibleRecipients: adds the laggards to whatever is already picked.
//
// "Has left" goes through `adminBotIsAlumniMember`, which reads `member_type` as well as `status`:
// the roster spells it in the type for 22 of the lab's 24 alumni, with no status at all. Somebody
// who left mid-onboarding has every remaining step unticked forever, so a `status`-only test --
// which this was -- ticked nearly all of them into the recipient list on one press. The send
// refused them (`sendMemberNudge` asks the same helper), but they still had to be unpicked by hand.
function selectOnboardingLaggards(
  props: AdminBotProps,
  members: AdminBotLabMember[],
  stepId: string,
): void {
  const laggards = members
    .filter((member) => !adminBotIsAlumniMember(member) && member.status !== "external")
    .filter((member) => !hasCompletedOnboardingStep(member, stepId))
    .map((member) => member.id);
  props.onNudgeSetRecipients([...new Set([...props.memberNudge.selectedMemberIds, ...laggards])]);
}

function matchesRecipient(
  member: AdminBotLabMember,
  papers: AdminBotPaperRecord[],
  filters: RecipientFilters,
): boolean {
  if (filters.status && memberDisplayStatus(member) !== filters.status) {
    return false;
  }
  if (filters.branch && member.research_branch !== filters.branch) {
    return false;
  }
  if (filters.privilege && member.privilege_level !== filters.privilege) {
    return false;
  }
  if (filters.project && !member.projects?.includes(filters.project)) {
    return false;
  }
  if (!filters.search && !filters.conference) {
    return true;
  }
  const conferences = ongoingConferencesForMember(member, papers);
  if (filters.conference && !conferences.includes(filters.conference)) {
    return false;
  }
  return (
    !filters.search ||
    [
      member.name,
      member.email,
      member.slack_user_id,
      member.research_branch,
      ...(member.research_topics ?? []),
      ...(member.projects ?? []),
      ...conferences,
    ]
      .filter(Boolean)
      .join(" ")
      .toLocaleLowerCase()
      .includes(filters.search.trim().toLocaleLowerCase())
  );
}

function renderAnnouncementRecipients(
  props: AdminBotProps,
  members: AdminBotLabMember[],
  papers: AdminBotPaperRecord[],
) {
  const channel = props.memberNudge.channel;
  const selected = new Set(props.memberNudge.selectedMemberIds);
  const view = recipientView(props.data);
  const filtered = members.filter((member) => matchesRecipient(member, papers, view.filters));
  view.page = Math.min(
    view.page,
    Math.max(0, Math.ceil(filtered.length / RECIPIENT_PAGE_SIZE) - 1),
  );
  const offset = view.page * RECIPIENT_PAGE_SIZE;
  const pageMembers = filtered.slice(offset, offset + RECIPIENT_PAGE_SIZE);
  const statuses = [...new Set(members.map((member) => memberDisplayStatus(member)))].toSorted();
  const branches = [
    ...new Set(
      members.flatMap((member) => (member.research_branch ? [member.research_branch] : [])),
    ),
  ].toSorted();
  const privileges = [...new Set(members.map((member) => member.privilege_level))].toSorted();
  const projects = [...new Set(members.flatMap((member) => member.projects ?? []))].toSorted();
  // Only venues someone on the roster still has live work for: announcing about a conference
  // whose papers are all finished has no audience.
  // Taken from the active papers themselves, not from the roster. Deriving it per member meant a
  // paper whose authors do not resolve to a member record contributed no venue at all, so real
  // ongoing conferences went missing from the list.
  const conferences = [...new Set(papers.filter(isOngoingPaper).map(paperConference))].toSorted(
    (left, right) => left.localeCompare(right),
  );
  const filterFields: FilterBarField[] = [
    {
      name: "status",
      label: "Status",
      value: view.filters.status,
      options: filterOptions(statuses, friendly),
    },
    {
      name: "branch",
      label: "Branch",
      value: view.filters.branch,
      options: filterOptions(branches),
    },
    {
      name: "privilege",
      label: "Access",
      value: view.filters.privilege,
      options: filterOptions(privileges, (value) => privilegeLabels[value] ?? friendly(value)),
    },
    {
      name: "project",
      label: "Project",
      value: view.filters.project,
      options: filterOptions(projects),
    },
    {
      name: "conference",
      label: "Conference",
      value: view.filters.conference,
      options: filterOptions(conferences),
    },
  ];
  return html`
    <section class="adminbot-nudge-recipients">
      <form
        class="adminbot-member-filters adminbot-member-toolbar"
        @input=${(event: Event) => {
          if (event.target instanceof HTMLInputElement) {
            filterAnnouncementRecipients(event, props);
          }
        }}
        @change=${(event: Event) => {
          if (event.target instanceof HTMLSelectElement) {
            filterAnnouncementRecipients(event, props);
          }
        }}
        @submit=${(event: Event) => event.preventDefault()}
      >
        <adminbot-filter-bar
          placeholder="Search people"
          search-label="Search recipients"
          .searchValue=${view.filters.search}
          .fields=${filterFields}
        ></adminbot-filter-bar>
        <span class="adminbot-member-toolbar__count">
          <strong>${selected.size} selected</strong> ·
          <span data-recipient-result-count
            >${filtered.length} ${filtered.length === 1 ? "person" : "people"}</span
          >
        </span>
      </form>
      <div class="adminbot-nudge-recipients__actions">
        <button
          type="button"
          class="btn btn--sm"
          @click=${(event: Event) => selectAllVisibleRecipients(event, props)}
        >
          Select all visible
        </button>
        <button
          type="button"
          class="btn btn--sm"
          title="Members (excluding alumni/external) who haven't marked the LinkedIn onboarding step done"
          @click=${() => selectOnboardingLaggards(props, members, "linkedin")}
        >
          Select: LinkedIn not joined
        </button>
        ${selected.size
          ? html`<button
              type="button"
              class="btn btn--sm btn--ghost"
              @click=${() => props.onNudgeSetRecipients([])}
            >
              Clear selection
            </button>`
          : nothing}
      </div>
      <div class="adminbot-member-sheet__scroll">
        <table>
          <thead>
            <tr>
              <th><span class="sr-only">Selected</span></th>
              <th>Person</th>
              <th>Status</th>
              <th>Projects</th>
              <th>Conferences</th>
            </tr>
          </thead>
          <tbody>
            ${pageMembers.map((member) => {
              const memberConferences = ongoingConferencesForMember(member, papers);
              const hasContact = announceChannelHasContact(member, channel);
              const contact = channel === "slack" ? member.slack_user_id : member.email;
              return html`<tr
                data-status=${memberDisplayStatus(member)}
                data-branch=${member.research_branch ?? ""}
                data-privilege=${member.privilege_level}
                data-projects=${(member.projects ?? []).join("|")}
                data-conferences=${memberConferences.join("|")}
                data-member-id=${member.id}
              >
                <td>
                  <input
                    type="checkbox"
                    aria-label=${`Send to ${member.name}`}
                    ?checked=${selected.has(member.id)}
                    ?disabled=${!hasContact}
                    title=${hasContact
                      ? ""
                      : channel === "slack"
                        ? "No Slack ID on file"
                        : "No email on file"}
                    @change=${() => props.onNudgeToggleRecipient(member.id)}
                  />
                </td>
                <td class="adminbot-member-sheet__person">
                  <strong>${member.name}</strong>${renderMemberBadgeSymbols(member.assigned_badges)}
                  <small
                    >${contact ??
                    html`<span class="adminbot-nudge-recipients__missing"
                      >${channel === "slack" ? "No Slack ID" : "No email"}</span
                    >`}</small
                  >
                </td>
                <td>
                  <span class="adminbot-status adminbot-status--${memberDisplayStatus(member)}"
                    >${friendly(memberDisplayStatus(member))}</span
                  >
                </td>
                <td>${renderMemberTags(member.projects)}</td>
                <td>${renderMemberTags(memberConferences)}</td>
              </tr>`;
            })}
          </tbody>
        </table>
        ${filtered.length === 0
          ? html`<p class="adminbot-member-sheet__empty muted">
              ${members.length === 0 ? "No lab members yet." : "No matching people."}
            </p>`
          : nothing}
      </div>
      <nav class="adminbot-form__actions" aria-label="Recipient pages">
        <span role="status">
          ${filtered.length === 0
            ? "Showing 0 of 0"
            : `Showing ${offset + 1}–${offset + pageMembers.length} of ${filtered.length}`}
        </span>
        <button
          class="btn btn--sm"
          type="button"
          ?disabled=${view.page === 0}
          @click=${() => {
            view.page--;
            props.onRerender?.();
          }}
        >
          Previous
        </button>
        <button
          class="btn btn--sm"
          type="button"
          ?disabled=${offset + RECIPIENT_PAGE_SIZE >= filtered.length}
          @click=${() => {
            view.page++;
            props.onRerender?.();
          }}
        >
          Next
        </button>
      </nav>
    </section>
  `;
}

function renderAnnouncements(props: AdminBotProps) {
  const draft = props.memberNudge;
  const recipientCount = draft.selectedMemberIds.length;
  return html`
    <div class="adminbot-announce">
      <div class="adminbot-form adminbot-announce__compose">
        <label class="adminbot-form__field">
          <span>Channel</span>
          <select
            .value=${draft.channel}
            @change=${(event: Event) =>
              props.onNudgeChannelChange(
                (event.target as HTMLSelectElement).value as MemberNudgeChannel,
              )}
          >
            <option value="slack">Slack</option>
            <option value="email">Email</option>
          </select>
        </label>
        ${draft.channel === "email"
          ? html`<label class="adminbot-form__field">
              <span>Subject</span>
              <input
                .value=${draft.subject}
                @input=${(event: Event) =>
                  props.onNudgeSubjectChange((event.target as HTMLInputElement).value)}
                placeholder="Lab announcement"
              />
            </label>`
          : nothing}
        <label class="adminbot-form__field adminbot-announce__message">
          <span>Message</span>
          <textarea
            rows="5"
            .value=${draft.message}
            @input=${(event: Event) =>
              props.onNudgeMessageChange((event.target as HTMLTextAreaElement).value)}
            placeholder="Write your announcement or nudge…"
          ></textarea>
        </label>
        <div class="adminbot-form__actions">
          <button
            class="btn primary"
            type="button"
            ?disabled=${draft.busy}
            @click=${() => props.onSendNudge()}
          >
            ${draft.busy
              ? "Sending…"
              : `Send to ${recipientCount} recipient${recipientCount === 1 ? "" : "s"}`}
            <adminbot-practice-label></adminbot-practice-label>
          </button>
        </div>
      </div>
      ${renderAnnouncementRecipients(props, props.data.members, props.data.papers)}
    </div>
  `;
}

function renderPanel(props: AdminBotProps) {
  const general = props.mode === "general";
  switch (props.panel) {
    case "reimbursements":
      // Step-by-step prep first; the older chat assistant stays one click away below it.
      void import("./reimbursement-steps.ts");
      return html`<div class="card adminbot-card adminbot-card--wide">
        <adminbot-reimbursement-steps
          .baseUrl=${resolveAdminBotBaseUrl(loadSettings())}
          .sessionToken=${loadStoredMemberSession()?.sessionToken ?? ""}
        ></adminbot-reimbursement-steps>
        <details class="adminbot-reimbursement-assistant">
          <summary>Ask the reimbursement assistant instead</summary>
          ${renderAdminBotReimbursements({
            canSubmit: props.connected,
            state: props.reimbursement,
            onMessage: props.onReimbursementMessage,
            onGenerate: props.onGenerateReimbursement,
            onReset: props.onResetReimbursement,
            onFunderChange: props.onReimbursementFunderChange,
            onSubmit: props.onSubmitReimbursement,
          })}
        </details>
      </div>`;
    case "actions":
      if (general) {
        return renderPanel({ ...props, panel: "papers" });
      }
      return html`
        <div class="card adminbot-card adminbot-card--wide">${renderPendingPage(props)}</div>
      `;
    case "settings":
      if (general) {
        return renderPanel({ ...props, panel: "papers" });
      }
      return html`
        <div class="card adminbot-card adminbot-card--wide">
          ${renderSettings(props, props.data.settings, props.data.sensitiveInfo)}
        </div>
      `;
    case "members":
      return html`
        <div class="card adminbot-card adminbot-card--wide">
          ${renderMembers(props, props.data.members)}
        </div>
      `;
    case "papers":
      return html`
        <div class="card adminbot-card adminbot-card--wide">
          ${renderPapers(props, props.data.papers)}
        </div>
      `;
    case "announcements":
      if (general) {
        return renderPanel({ ...props, panel: "papers" });
      }
      return html`
        <div class="card adminbot-card adminbot-card--wide">${renderAnnouncements(props)}</div>
      `;
  }
}

export function renderAdminBot(props: AdminBotProps) {
  const firstLoadPending = props.loading && props.data.loadedAt === null;
  const firstLoadFailed = Boolean(props.error) && props.data.loadedAt === null;
  const general = props.mode === "general";
  // The lab-wide roll-up belongs to the page that is about the lab. On Reimbursement Form Prep or
  // Announcements it was four numbers about something else entirely, sitting above the thing you
  // came for -- and the strapline over it described the whole product rather than the page, which
  // is a thing you read once and then scroll past forever.
  const isLabOverview = props.panel === "papers";
  // Everybody signed in gets Add member; for a non-admin it opens the request form, and the member
  // is added only once an admin approves (views/member-requests.ts).
  const addMember =
    props.panel === "members" && (!general || (props.signedInMemberId && props.memberRequests));
  const addPaper = props.panel === "papers" && (!general || props.signedInMemberId);
  return html`
    <section class="adminbot-shell" aria-busy=${props.loading ? "true" : "false"}>
      <div class="adminbot-actions">
        ${props.actionsLead ?? nothing}
        ${addMember
          ? html`<button
              class="btn btn--sm primary"
              type="button"
              popovertarget=${general ? MEMBER_REQUEST_POPOVER_ID : "adminbot-add-member"}
            >
              Add member
            </button>`
          : nothing}
        ${props.panel === "members" && (!general || props.signedInMemberId)
          ? html`<button
              class="btn btn--sm"
              type="button"
              popovertarget=${INTERVIEW_INVITE_POPOVER_ID}
            >
              Invite interviewee
            </button>`
          : nothing}
        ${addPaper
          ? html`<button
              class="btn btn--sm primary"
              type="button"
              popovertarget="adminbot-add-paper"
            >
              Add paper
            </button>`
          : nothing}
      </div>

      ${props.notice
        ? html`<div class="callout ${props.notice.kind === "error" ? "danger" : "success"}">
            ${props.notice.text}
          </div>`
        : nothing}
      ${props.error ? html`<div class="callout danger" role="alert">${props.error}</div>` : nothing}
      ${firstLoadPending
        ? html`<div class="adminbot-empty" role="status" data-testid="adminbot-first-load">
            Loading AdminBot…
          </div>`
        : nothing}
      ${firstLoadFailed
        ? html`<div class="adminbot-empty" data-testid="adminbot-first-load-error">
            <button class="btn btn--sm" type="button" @click=${props.onRefresh}>Try again</button>
          </div>`
        : nothing}
      ${isLabOverview && !firstLoadPending && !firstLoadFailed
        ? html`<div class="adminbot-metrics" data-testid="adminbot-metrics">
            ${general ? nothing : renderMetric("pending", adminQueueTotal(props.data, "proposals"))}
            ${renderMetric("members", props.data.members.length)}
            ${renderMetric("papers", props.data.papers.length)}
            ${general ? nothing : renderMetric("nudges", adminQueueTotal(props.data, "nudges"))}
          </div>`
        : nothing}
      ${firstLoadPending || firstLoadFailed
        ? nothing
        : html`<section class="grid grid-cols-2 adminbot-grid">${renderPanel(props)}</section>`}
    </section>
  `;
}
