import { html, nothing } from "lit";
import { ifDefined } from "lit/directives/if-defined.js";
import { live } from "lit/directives/live.js";
import { ref } from "lit/directives/ref.js";
import {
  adminBotMemberFieldVisibility,
  adminBotSlackActivityOf,
  adminBotSlackActivityThreshold,
  adminBotSlackActivityWindowDays,
  adminBotTimelineEntryTarget,
  isAdminBotFullMember,
} from "../../../../../extensions/adminbot/src/contracts/actions.js";
import {
  adminBotBadgeEmoji,
  ADMINBOT_BADGE_DESCRIPTION_MAX,
  ADMINBOT_BADGE_RATIONALE_MAX,
} from "../../../../../extensions/adminbot/src/contracts/badges.js";
import { adminBotDriveFileId } from "../../../../../extensions/adminbot/src/contracts/drive-links.js";
import {
  MEMBER_CITY_OPTIONS,
  MEMBER_AFFILIATION_OPTIONS,
} from "../../../../../extensions/adminbot/src/contracts/member-profile-values.js";
import {
  formatAdminBotMemberRoles,
  formatAdminBotMultiAnswer,
  parseAdminBotMemberRoles,
} from "../../../../../extensions/adminbot/src/contracts/member-roles.js";
import { t } from "../../../i18n/index.ts";
import { toggleAdminBotPaperCard } from "../../adminbot/controllers/paper-slots.ts";
import type { AppViewState } from "../../app-view-state.ts";
import { buildExternalLinkRel, EXTERNAL_LINK_TARGET } from "../../external-link.ts";
import { icons } from "../../icons.ts";
import type { Tab } from "../../navigation.ts";
import type { BadgeDefinition } from "../api/badges.ts";
import type { MemberProfileUpdate } from "../api/members.ts";
import { checkDriveAccess } from "../api/profile.ts";
import {
  loadStoredMemberSession,
  resolveAdminBotBaseUrl,
  type AssignedBadge,
  type BadgeSuggestionInput,
  type LabMember,
  MEMBER_MAP_VISIBILITIES,
  type MemberMapVisibility,
} from "../auth/session.ts";
import { flushAutosave, focusLeftForm, scheduleAutosave } from "../autosave.ts";
import { EMPTY_RECENT_EDITS, recentEditsKey } from "../controllers/recent-edits.ts";
import {
  joinPhoneNumber,
  resolvePhoneDial,
  splitPhoneNumber,
} from "../data/phone-country-codes.ts";
import { timezoneForLocation } from "../data/timezone-for-location.ts";
// The signed-in member's own record: what the lab knows about them, what it does not yet, and
// what they might do about it.
//
// Three jobs, in the order a person meets them:
//   1. Basic info and badges  -- what is on file.
//   2. Fill in the blanks     -- a form containing only the fields still empty, so completing a
//                                profile is a short task rather than a hunt through a full editor.
//   3. Suggestions            -- guidebook pointers derived from what is missing, so the advice is
//                                about this person rather than a generic welcome.
//
// Saving goes through the same self-edit path the Lab Members table uses, whose server-side
// whitelist drops governance fields. Nothing here can write privilege_level, status, or email.
import { renderDateControl } from "../date-control.ts";
import {
  isOptionalMemberField,
  PROFILE_FIELD_GROUPS,
  type ProfileField,
  type ProfileFieldGroup,
} from "../member-fields.ts";
import { renderMonthDayControl } from "../month-day-control.ts";
import { multiSelectOptionsFor, renderMultiSelectField } from "../multi-select-field.ts";
import { ownPapers } from "../projects/model.ts";
import { onViewSessionReset } from "../view-session-reset.ts";
import { renderMemberBadgeSymbols, badgeCountLabel } from "./badge-symbols.ts";
import { renderCountrySelect } from "./country-select.ts";
import { renderMemberSelect } from "./member-select.ts";
import { renderPageViews, viewFromHash, writeViewHash } from "./page-views.ts";
import { checkAccount, isCheckableField } from "./profile-account-check.ts";
import {
  blankFields,
  EDITABLE_FIELDS,
  fieldLabel,
  findOwnMember,
  isMemberAnswerable,
  requiredFieldCount,
  takePendingFieldFocus,
  valueOf,
} from "./profile-fields.ts";
import { renderRecentEdits } from "./recent-edits.ts";

export type ProfileProps = {
  badgesDisabled?: boolean;
  onSave: (memberId: string, fields: MemberProfileUpdate) => void;
  /** Fetches this record's edit history, called when the panel is opened. */
  onLoadRecentEdits?: (subject: "member" | "paper", id: string) => void;
  onPolishPhoto?: () => void;
  onApplyPolishedPhoto?: (variantId: string) => void;
  /** `memberId` is who the badge is for; omitted means the viewer themselves. */
  onSubmitBadgeNomination?: (badgeId: string, evidence: string, memberId?: string) => void;
  onPickBadgeNominee?: (memberId: string) => void;
  onOpenBadgeNominee?: () => void;
  /** Propose a badge the catalogue does not have. An admin decides whether it joins. */
  onSubmitBadgeSuggestion?: (input: BadgeSuggestionInput) => void;
  onToggleBadgeSuggestForm?: (open: boolean) => void;
  onNavigateToTab?: (tab: Tab) => void;
  /**
   * The passive "Use my precise location" line, rendered under the map-visibility row. Built by the
   * surface (views/precise-location.ts) so this view stays free of the geolocation controller.
   */
  preciseLocation?: unknown;
};

// Rendered as a row of links under the name rather than as rows in the field table -- they are
// somewhere to go, not facts to read.
const SOCIAL_FIELDS = [
  { key: "linkedin_url", labelKey: "profile.social.linkedin" },
  { key: "twitter_url", labelKey: "profile.social.twitter" },
  { key: "github_url", labelKey: "profile.social.github" },
  { key: "scholar_url", labelKey: "profile.social.scholar" },
  { key: "acl_anthology_url", labelKey: "profile.social.aclAnthology" },
] as const;

type EditableField = ProfileField;

// Buckets a field list under PROFILE_FIELD_GROUPS' fixed order, dropping any group that has no
// fields to show (relevant to the blanks form, where most groups are usually already complete).
function groupFields(fields: EditableField[]): Array<{
  id: ProfileFieldGroup;
  labelKey: string;
  icon: keyof typeof icons;
  fields: EditableField[];
}> {
  return PROFILE_FIELD_GROUPS.map((group) => ({
    ...group,
    fields: fields.filter((field) => field.group === group.id),
  })).filter((group) => group.fields.length > 0);
}

// One timer for the basics form -- see adminbot/autosave.ts for the shared timing rules.
let basicsSaveTimer: ReturnType<typeof setTimeout> | undefined;

// PROFILE_FIELDS carries its keys as plain `string` (it is data, not a `const`-narrowed
// tuple -- the whole point of the schema is that it's one editable table, not a union type
// enumerated at compile time), so writing through them needs an explicit escape from
// MemberProfileUpdate's closed key set. The server is the actual gate on which keys are
// accepted; this only exists to satisfy the compiler about a key that's already known-dynamic.
function setField(fields: MemberProfileUpdate, key: string, value: unknown): void {
  (fields as Record<string, unknown>)[key] = value;
}

// Fires alongside every autosave commit for the fields that have a real "does this account
// exist" check (see profile-account-check.ts). A superseded check aborts its own in-flight
// fetch, so typing a second GitHub handle before the first lookup returns can never let the
// first response land after the second and show a stale result.
// One controller per field, not one per run: a shared controller made an edit to either field
// cancel the other's in-flight lookup, so the two checks superseded each other rather than only
// themselves.
const accountCheckAborts = new Map<string, AbortController>();

// The last value each field was actually looked up with. A commit sends the whole record, so
// without this every save re-checked both accounts whether or not they had changed -- and GitHub
// allows 60 unauthenticated requests an hour per IP, which a lab shares behind one campus address.
const accountCheckedValues = new Map<string, string>();

function runAccountChecks(form: HTMLFormElement, state: AppViewState): void {
  const data = new FormData(form);
  for (const field of ["github_url", "openreview_id"] as const) {
    if (!data.has(field)) {
      continue;
    }
    const value = String(data.get(field) ?? "").trim();
    if (!value) {
      accountCheckAborts.get(field)?.abort();
      accountCheckAborts.delete(field);
      accountCheckedValues.delete(field);
      if (state.profileAccountChecks[field]) {
        const next = { ...state.profileAccountChecks };
        delete next[field];
        state.profileAccountChecks = next;
      }
      continue;
    }
    // Already answered for this exact value, and not still in flight.
    if (accountCheckedValues.get(field) === value && state.profileAccountChecks[field]) {
      continue;
    }
    accountCheckAborts.get(field)?.abort();
    const controller = new AbortController();
    accountCheckAborts.set(field, controller);
    accountCheckedValues.set(field, value);
    state.profileAccountChecks = {
      ...state.profileAccountChecks,
      [field]: { status: "checking" },
    };
    void checkAccount(field, value, controller.signal).then((result) => {
      if (controller.signal.aborted) {
        return;
      }
      state.profileAccountChecks = { ...state.profileAccountChecks, [field]: result };
    });
  }
  runDriveChecks(form, state);
}

function runDriveChecks(form: HTMLFormElement, state: AppViewState): void {
  const data = new FormData(form);
  const session = loadStoredMemberSession();
  if (!session) {
    return;
  }
  for (const field of ["cv_url", "one_on_one_folder_url", "availability_doc_url"] as const) {
    if (!data.has(field)) {
      continue;
    }
    const value = String(data.get(field) ?? "").trim();
    if (!adminBotDriveFileId(value)) {
      accountCheckAborts.get(field)?.abort();
      accountCheckedValues.delete(field);
      if (state.profileAccountChecks[field]) {
        const next = { ...state.profileAccountChecks };
        delete next[field];
        state.profileAccountChecks = next;
      }
      continue;
    }
    if (accountCheckedValues.get(field) === value && state.profileAccountChecks[field]) {
      continue;
    }
    accountCheckAborts.get(field)?.abort();
    const controller = new AbortController();
    accountCheckAborts.set(field, controller);
    accountCheckedValues.set(field, value);
    state.profileAccountChecks = { ...state.profileAccountChecks, [field]: { status: "checking" } };
    void checkDriveAccess(
      value,
      session.sessionToken,
      resolveAdminBotBaseUrl(state.settings),
      controller.signal,
    ).then((result) => {
      if (controller.signal.aborted) {
        return;
      }
      state.profileAccountChecks = {
        ...state.profileAccountChecks,
        [field]: result.ok
          ? {
              status: result.value.status === "accessible" ? "verified" : "warning",
              message: result.value.message,
            }
          : {
              status: "warning",
              message:
                "Could not check Drive access. Make sure Jinesis.adminbot@gmail.com or anyone with the link can view this file.",
            },
      };
    });
  }
}

function renderAccountCheckStatus(state: AppViewState, field: EditableField) {
  if (
    !isCheckableField(field.key) &&
    !["cv_url", "one_on_one_folder_url", "availability_doc_url"].includes(field.key)
  ) {
    return nothing;
  }
  const check = state.profileAccountChecks[field.key];
  if (!check || check.status === "unknown") {
    return nothing;
  }
  return html`
    <span
      class="profile__account-check profile__account-check--${check.status}"
      data-testid="profile-account-check-${field.key}"
    >
      ${check.status === "checking"
        ? t("profile.accountCheck.checking")
        : check.status === "verified"
          ? (check.message ?? t("profile.accountCheck.verified"))
          : check.message}
    </span>
  `;
}

// What the control shows, which is the stored value except when there is a prefill to offer.
//
// Only timezone has one: it is the single field on this page that is derivable from another field
// the member already filled in, so making them restate it in a 400-entry dropdown was pure
// friction. The suggestion is shown selected but is not stored until an autosave commits the form
// like any other edit -- see renderPrefillHint, which says where the value came from so a wrong
// guess is visible before it is saved.
function displayValue(member: LabMember, field: EditableField): string {
  const stored = valueOf(member, field);
  if (stored || field.key !== "timezone") {
    return stored;
  }
  return prefilledTimezone(member) ?? "";
}

function prefilledTimezone(member: LabMember): string | null {
  if (String(member.timezone ?? "").trim()) {
    return null;
  }
  return timezoneForLocation(String(member.location ?? ""));
}

/**
 * Says a WhatsApp number is missing its country code.
 *
 * Advisory, not a save-blocker. Most of the 87 numbers already on the roster were imported without
 * one, and this form PUTs every field on each autosave — so rejecting the value would make those
 * members unable to save *any* profile edit until they fixed a field they may not have thought
 * about. The nudge is visible, the correction is theirs to make.
 */
/**
 * Fields whose name cannot carry their whole meaning, mapped to an i18n key explaining them.
 *
 * Two of them ask for something a member has no reason to have heard of — a LinkedIn URN is not a
 * thing LinkedIn's own UI ever names, and "application form answers" is a link only the applicant
 * can produce. Both used to be explained in the suggestions stack at the bottom of the page, which
 * meant reading the explanation and filling the field were separated by the whole form, and the
 * explanation disappeared the moment the field was filled — so anyone correcting a wrong value had
 * nothing left to check against.
 */
const FIELD_HELP: Record<string, string> = {
  next_position: "profile.help.nextPosition",
  admission_results: "profile.help.admissionResults",
  personal_circumstances: "profile.help.personalCircumstances",
  current_city: "profile.help.currentCity",
  linkedin_urn: "profile.help.linkedinUrn",
  intake_form_url: "profile.help.intakeFormUrl",
  cv_url: "profile.help.cvUrl",
  one_on_one_folder_url: "profile.help.oneOnOneFolderUrl",
  elevator_pitch: "profile.help.elevatorPitch",
};

// Hover or focus reveals it; `aria-describedby` is what makes it reachable without a pointer.
// The trigger cancels its own click because this whole row is a <label>, and a click inside a label
// is forwarded to the control it wraps -- without this, reading the help would retarget the caret
// into the input underneath.
function renderFieldHelp(field: EditableField) {
  const helpKey = FIELD_HELP[field.key];
  if (!helpKey) {
    return nothing;
  }
  const id = `profile-help-${field.key}`;
  return html`
    <span class="profile__help">
      <button
        type="button"
        class="profile__help-trigger"
        data-testid=${`profile-help-${field.key}`}
        aria-describedby=${id}
        aria-label=${t("profile.help.trigger", { field: t(field.labelKey) })}
        @click=${(event: Event) => event.preventDefault()}
      >
        i
      </button>
      <span class="profile__help-bubble" id=${id} role="tooltip">${t(helpKey)}</span>
    </span>
  `;
}

// The member cannot type this one in, so the only thing they need from it is whether it is on
// file yet -- and, while it is not, the collector link that produces it (renderFieldAction).
function renderUrnStatus(member: LabMember, field: EditableField) {
  if (field.key !== "linkedin_urn") {
    return nothing;
  }
  const isSet = Boolean(String(member.linkedin_urn ?? "").trim());
  return html`
    <span
      class=${`profile__urn-status ${isSet ? "profile__urn-status--set" : "profile__urn-status--unset"}`}
      data-testid="profile-urn-status"
    >
      ${isSet ? t("profile.urn.set") : t("profile.urn.unset")}
    </span>
  `;
}

function renderWhatsappHint(member: LabMember, field: EditableField) {
  if (field.key !== "whatsapp") {
    return nothing;
  }
  const value = String(member.whatsapp ?? "").trim();
  if (!value || value.startsWith("+")) {
    return nothing;
  }
  return html`
    <span class="profile__prefill" data-testid="profile-whatsapp-hint">
      ${t("profile.whatsapp.needsCountryCode")}
    </span>
  `;
}

// The one field nobody can fill in from what they already know: LinkedIn publishes no mapping from
// a vanity URL to a URN, so the value only exists once the member reads it off the collector. That
// hand-off belongs against the input it feeds, not in a card elsewhere on the page.
const LINKEDIN_URN_COLLECTOR_URL = "https://linkedin-urn-collector.vercel.app";

function renderFieldAction(field: EditableField) {
  if (field.key !== "linkedin_urn") {
    return nothing;
  }
  return html`
    <a
      class="profile__field-action"
      href=${LINKEDIN_URN_COLLECTOR_URL}
      target=${EXTERNAL_LINK_TARGET}
      rel=${buildExternalLinkRel()}
      data-testid="profile-urn-collector"
    >
      ${t("profile.suggestions.urnLink")}
      <span class="profile__field-action-icon" aria-hidden="true">${icons.externalLink}</span>
    </a>
  `;
}

// The shape rule for fields that have one, stated where the answer is typed. The service refuses a
// link whose host or path is wrong, and until now that rule only ever reached the member as a
// rejected save naming a field they had to go find.
function renderFieldHint(field: EditableField) {
  if (!field.hintKey) {
    return nothing;
  }
  return html`<span class="profile__field-hint" data-testid=${`profile-hint-${field.key}`}
    >${t(field.hintKey)}</span
  >`;
}

/**
 * Who reads this answer.
 *
 * Only drawn on the private ones. A badge on all twenty-eight would be noise nobody reads and would
 * make the four that matter harder to find, and "the lab can see this" is already what a member
 * assumes about a roster -- the surprise worth printing is the exception.
 *
 * The list comes from the same contract the service redacts on, so the label cannot promise
 * something the boundary does not do.
 */
function renderFieldVisibility(field: EditableField) {
  const visibility = adminBotMemberFieldVisibility(field.key);
  if (visibility === "lab") {
    return nothing;
  }
  return html`<span
    class="profile__field-visibility"
    data-testid=${`profile-visibility-${field.key}`}
    >${icons.lock}${t(
      visibility === "self" ? "profile.visibility.self" : "profile.visibility.members",
    )}</span
  >`;
}

function renderPrefillHint(member: LabMember, field: EditableField) {
  if (field.key !== "timezone") {
    return nothing;
  }
  const suggestion = prefilledTimezone(member);
  if (!suggestion) {
    return nothing;
  }
  return html`
    <span class="profile__prefill" data-testid="profile-timezone-prefill">
      ${t("profile.timezone.prefilled", {
        zone: suggestion,
        location: String(member.location ?? "").trim(),
      })}
    </span>
  `;
}

/**
 * The profile's parts, one at a time. Stacked, they ran to eight screens; as tabs, each part is one
 * click away and a count on the tab says where the lab is still waiting on an answer.
 *
 * The first four are the basics form's field groups. The form itself stays whole on the page with
 * the other groups hidden: its save reads every field, and a field missing from it would be saved
 * as blank.
 */
const PROFILE_VIEWS = [
  { id: "identity", label: "About me" },
  { id: "research", label: "Research" },
  { id: "links", label: "Links" },
  { id: "work", label: "Work" },
  { id: "photo", label: "Photo" },
  { id: "badges", label: "Badges" },
] as const;
type ProfileView = (typeof PROFILE_VIEWS)[number]["id"];
let profileView: ProfileView | null = null;

function currentProfileView(): ProfileView {
  return profileView ?? viewFromHash(PROFILE_VIEWS, "identity");
}

function consumePendingFieldFocus(): void {
  const key = takePendingFieldFocus();
  if (!key || typeof document === "undefined") {
    return;
  }
  // A link to one field opens the part of the page that holds it.
  const group = EDITABLE_FIELDS.find((field) => field.key === key)?.group;
  if (group && PROFILE_VIEWS.some((view) => view.id === group)) {
    profileView = group as ProfileView;
    writeViewHash(group);
  }
  // After paint: the control this names is rendered by the same template that is running now.
  requestAnimationFrame(() => {
    const control = document.querySelector<HTMLElement>(
      `.profile__form-row [name="${CSS.escape(key)}"]`,
    );
    control?.scrollIntoView({ block: "center" });
    control?.focus();
  });
}

// Badges are earned, so each one is derived from a fact on the record rather than stored. A badge
// nobody can explain is worse than no badge.
export function badgesFor(state: AppViewState, member: LabMember): string[] {
  const badges: string[] = [];
  const onboarding = state.adminBotOnboarding;
  const steps = onboarding?.steps ?? [];
  if (steps.length && steps.every((step) => step.status === "complete")) {
    badges.push(t("profile.badges.onboarded"));
  }
  if (!blankFields(member).length) {
    badges.push(t("profile.badges.profileComplete"));
  }
  const papers = state.adminBotData?.papers ?? [];
  const memberName = (member.name ?? "").trim().toLowerCase();
  const authored = papers.filter(
    (paper) =>
      paper.submitted_by_member_id === member.id ||
      (memberName &&
        (paper.authors ?? []).some((author) => author.trim().toLowerCase() === memberName)),
  );
  if (authored.length) {
    badges.push(`${t("profile.badges.author")} · ${authored.length}`);
  }
  if (papers.some((paper) => paper.mentor_member_id === member.id)) {
    badges.push(t("profile.badges.mentor"));
  }
  // Role is deliberately absent: the header already states it in the pill beside the name, and a
  // badge is meant to be something earned from the record rather than a second copy of a field the
  // member picked from a dropdown.
  return badges;
}

function assignedBadgeLabel(badge: Pick<AssignedBadge, "name" | "tier">): string {
  return badge.tier ? `${badge.name} · ${badge.tier}` : badge.name;
}

/**
 * The badges still open to whoever the form is currently about.
 *
 * Keyed on the nominee rather than the viewer: a family the nominee already holds, or already has
 * queued, is not nominable for them, and those are different sets for different people. The pending
 * side is only as complete as what this viewer can see -- a member reads their own nominations and
 * the ones they filed, not the whole queue -- so a badge somebody else has already put forward can
 * still be offered here. The service refuses that with a 409, which is the right place for it: the
 * alternative is publishing the pending queue to the whole lab to save one rejected submit.
 */
function availableBadgeDefinitions(state: AppViewState, nominee: LabMember): BadgeDefinition[] {
  const assignedFamilies = new Set(
    ((nominee.assigned_badges ?? []) as AssignedBadge[]).map((badge) => badge.family_key),
  );
  const pendingFamilies = new Set(
    (state.profileBadgeNominations ?? [])
      .filter(
        (nomination) => nomination.status === "pending" && nomination.member_id === nominee.id,
      )
      .map((nomination) => nomination.family_key),
  );
  return (state.adminBotBadgeDefinitions ?? []).filter(
    (badge) => !assignedFamilies.has(badge.family_key) && !pendingFamilies.has(badge.family_key),
  );
}

/**
 * Who the nomination form is about right now.
 *
 * Falls back to the viewer whenever the picked id names nobody the roster knows -- a stale
 * selection left over from a roster reload should put the form back on the safe, self case rather
 * than render a badge list for a member who is not there.
 */
function badgeNominee(state: AppViewState, member: LabMember): LabMember {
  const pickedId = state.profileBadgeNomineeId ?? "";
  if (!pickedId || pickedId === member.id) {
    return member;
  }
  return (
    ((state.adminBotData?.members ?? []) as LabMember[]).find((row) => row.id === pickedId) ??
    member
  );
}

// Collects whatever the basics form holds. Governed fields have no input to read, so they cannot
// be submitted even by hand-editing the DOM -- the same reason the service whitelists them.
function collectBasics(form: HTMLFormElement): MemberProfileUpdate {
  const data = new FormData(form);
  const fields: MemberProfileUpdate = {};
  for (const field of EDITABLE_FIELDS) {
    if (field.key === "arr_reviewer_qualified" || field.key === "arr_review_capacity") continue;
    if (field.type === "image") {
      // Owned by the upload control, which saves on its own; no input to read here.
      continue;
    }
    const value = String(data.get(field.key) ?? "").trim();
    if (field.pattern || field.type === "date") {
      const input = form.elements.namedItem(field.key) as HTMLInputElement | null;
      // Keep an invalid legacy value visible, but never autosave it or erase it silently.
      if (input && !input.checkValidity()) {
        continue;
      }
    }
    if (field.type === "phone") {
      // The two controls are a country box and a number box; the record keeps one string. The
      // country box is free text with a suggestion list, so what it holds is resolved back to a
      // dial code rather than trusted as one.
      setField(
        fields,
        field.key,
        joinPhoneNumber(
          resolvePhoneDial(String(data.get(`${field.key}${PHONE_CODE_SUFFIX}`) ?? "")),
          value,
        ),
      );
    } else if (field.type === "multi_dropdown") {
      // getAll, not get: every checked box shares the field's name, and `get` would keep only the
      // first -- which is the single-answer limit this field exists to undo.
      const picked = data.getAll(field.key).map((entry) => String(entry));
      setField(
        fields,
        field.key,
        field.key === "role"
          ? formatAdminBotMemberRoles(picked)
          : formatAdminBotMultiAnswer(picked, field.options ?? []),
      );
    } else if (field.type === "list") {
      setField(
        fields,
        field.key,
        value
          .split(",")
          .map((entry) => entry.trim())
          .filter(Boolean),
      );
    } else if (field.type === "numeric") {
      // A blank or unparseable number is left off the update rather than sent as 0 -- the record
      // has no way to tell a real zero from a box nobody filled in.
      const parsed = Number(value);
      if (value && Number.isFinite(parsed)) {
        setField(fields, field.key, parsed);
      }
    } else {
      setField(fields, field.key, value);
    }
  }
  const qualification = data.get("arr_reviewer_qualified");
  if (qualification === "yes" || qualification === "no") {
    fields.arr_reviewer_qualified = qualification === "yes";
    if (qualification === "yes") {
      const value = String(data.get("arr_review_capacity") ?? "").trim();
      fields.arr_review_capacity = value ? Number(value) : null;
    }
  }
  fields.intake_form_unavailable = !fields.intake_form_url && data.has("intake_form_unavailable");
  const mapVisibility = data.get("map_visibility");
  if ((MEMBER_MAP_VISIBILITIES as readonly unknown[]).includes(mapVisibility)) {
    fields.map_visibility = mapVisibility as MemberMapVisibility;
  }
  return fields;
}

// The lab has no file storage behind this UI, so an upload is read in the browser and stored as a
// data URL on the member record. That keeps the picture with the profile and needs no bucket, at
// the cost of a size ceiling -- hence the limit and the explicit error rather than a silent
// failure at save time.
const MAX_AVATAR_BYTES = 512 * 1024;

async function acceptAvatarFile(
  state: AppViewState,
  member: LabMember,
  props: ProfileProps,
  event: Event,
): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file || !member.id) {
    return;
  }
  if (file.size > MAX_AVATAR_BYTES) {
    state.adminBotNotice = { kind: "error", text: t("profile.picture.tooLarge") };
    input.value = "";
    return;
  }
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
  props.onSave(member.id, { avatar_url: dataUrl });
  input.value = "";
}

// Every example answer is prefixed on the way into a placeholder. A bare "zhijing@cs.toronto.edu"
// sitting in an empty box reads as somebody else's address already saved to the profile; "ex."
// says the box is empty and this is only the shape of the answer.
// Returns undefined rather than "" for a field with no example, so the control renders no
// placeholder attribute at all instead of an empty one that reads as an unlabeled example.
function exampleFor(field: EditableField): string | undefined {
  return field.example ? t("profile.basics.example", { example: field.example }) : undefined;
}

const SHORT_TEXT_MAX_LENGTH = 200;
const PARAGRAPH_MAX_LENGTH = 2000;
// The country picker that accompanies a phone field. Suffixed rather than named after the record
// key, because the record has no column for it -- collectBasics folds it back into the number.
const PHONE_CODE_SUFFIX = "__dial";

// One control per answer type, so the shape a field expects is enforced by what you can
// physically type into it -- a dropdown can't hold a value off its own list, a numeric input
// can't hold letters, a date input can't hold "next Tuesday". The server re-validates all of it
// regardless (a form is a UI convenience, never the trust boundary), but the earlier and more
// specific the feedback, the less a bad save ever gets that far.

const PROJECT_CHIPS_MAX_VISIBLE = 4;

function renderProjectChips(state: AppViewState, props: ProfileProps): ReturnType<typeof html> {
  const papers = ownPapers(state);
  if (papers.length === 0) {
    return html`<span class="profile__project-empty">${t("profile.basics.noProjects")}</span>`;
  }
  const visible = papers.slice(0, PROJECT_CHIPS_MAX_VISIBLE);
  const overflow = papers.length - PROJECT_CHIPS_MAX_VISIBLE;
  return html`
    <div class="profile__project-chips">
      ${visible.map(
        (paper) => html`
          <button
            type="button"
            class="profile__project-chip"
            title=${paper.title}
            @click=${(e: Event) => {
              e.preventDefault();
              void toggleAdminBotPaperCard(state, paper.id);
              props.onNavigateToTab?.("myWork");
            }}
          >
            ${paper.alias || paper.title}
          </button>
        `,
      )}
      ${overflow > 0
        ? html`<span class="profile__project-overflow">+${overflow} more</span>`
        : nothing}
    </div>
  `;
}

/**
 * One field of the fill-in form: its label, its control, and everything hanging off it.
 *
 * A `<label>` for every field but the multi-answer ones. A label forwards a click anywhere inside
 * it to the first labelable control it contains, so a row whose control is a menu of checkboxes
 * would tick a role -- possibly one behind a closed dropdown -- when somebody clicked the word
 * "Role". Those rows get a plain container, and the checkbox group carries its own accessible name.
 */
function renderProfileFormRow(state: AppViewState, member: LabMember, field: EditableField) {
  if (field.key === "arr_review_capacity")
    return html` <label class="profile__form-row">
      <span class="profile__form-label"
        >${t("profile.arrReviewer.capacity")}
        <span data-arr-capacity-required ?hidden=${member.arr_reviewer_qualified !== true}
          >${renderMandatoryMark(field, "")}</span
        >
      </span>
      <input
        class="input"
        type="number"
        name="arr_review_capacity"
        min="0"
        step="1"
        ?required=${member.arr_reviewer_qualified === true}
        ?disabled=${member.arr_reviewer_qualified !== true}
        .value=${member.arr_review_capacity == null ? "" : String(member.arr_review_capacity)}
      />
    </label>`;

  if (field.key === "arr_reviewer_qualified")
    return html`<div>
      <label class="profile__form-row">
        <span class="profile__form-label"
          >${t("profile.arrReviewer.label")}
          ${renderMandatoryMark(field, displayValue(member, field))}
        </span>
        <select
          class="input"
          name="arr_reviewer_qualified"
          required
          @change=${(event: Event) => {
            const select = event.currentTarget as HTMLSelectElement;
            const capacity = select.form?.querySelector<HTMLInputElement>(
              '[name="arr_review_capacity"]',
            );
            if (capacity) {
              capacity.disabled = select.value !== "yes";
              capacity.required = select.value === "yes";
              const mark = capacity
                .closest("label")
                ?.querySelector<HTMLElement>("[data-arr-capacity-required]");
              if (mark) mark.hidden = select.value !== "yes";
            }
          }}
        >
          <option value="" disabled hidden ?selected=${member.arr_reviewer_qualified == null}>
            ${t("profile.arrReviewer.choose")}
          </option>
          <option value="yes" ?selected=${member.arr_reviewer_qualified === true}>
            ${t("profile.arrReviewer.yes")}
          </option>
          <option value="no" ?selected=${member.arr_reviewer_qualified === false}>
            ${t("profile.arrReviewer.no")}
          </option>
        </select>
      </label>
      <p class="profile__field-hint">
        ${t("profile.arrReviewer.hint")}
        <a
          href="https://aclrollingreview.org/qualifications"
          target="_blank"
          rel="noopener noreferrer"
          >${t("profile.arrReviewer.criteria")}</a
        >
      </p>
    </div>`;

  const body = html`
    <span class="profile__form-label">
      ${fieldLabel(field.key)}${renderMandatoryMark(
        field,
        displayValue(member, field),
      )}${renderFieldHelp(field)}
      ${field.adminOnly
        ? html`<span class="profile__optional">${t("profile.basics.adminFilled")}</span>`
        : isOptionalMemberField(field)
          ? html`<span class="profile__optional">${t("profile.basics.optional")}</span>`
          : nothing}
    </span>
    ${renderFieldInput(field, displayValue(member, field))} ${renderUrnStatus(member, field)}
    ${renderFieldAction(field)} ${renderFieldHint(field)} ${renderFieldVisibility(field)}
    ${renderPrefillHint(member, field)} ${renderWhatsappHint(member, field)}
    ${renderAccountCheckStatus(state, field)}
  `;
  return field.type === "multi_dropdown"
    ? html`<div class="profile__form-row">${body}</div>`
    : html`<label class="profile__form-row">${body}</label>`;
}

/**
 * "Show me on the lab map as", next to the city it is about. Not one of EDITABLE_FIELDS: it is a
 * privacy choice with a default, so it never counts towards completion or shows a required mark.
 */
function renderMapVisibilityRow(member: LabMember) {
  const current: MemberMapVisibility = member.map_visibility ?? "auto";
  return html`
    <label class="profile__form-row" data-testid="profile-map-visibility">
      <span class="profile__form-label">${t("profile.mapVisibility.label")}</span>
      <select class="input" name="map_visibility">
        ${MEMBER_MAP_VISIBILITIES.map(
          (option) => html`
            <option value=${option} ?selected=${option === current}>
              ${t(`profile.mapVisibility.${option}`)}
            </option>
          `,
        )}
      </select>
      <span class="profile__field-hint">${t("profile.mapVisibility.hint")}</span>
    </label>
  `;
}

function renderFieldInput(field: EditableField, currentValue: string) {
  // An admin-owned answer the member may still supply: shown, typable and pasteable, but outside
  // the required marks and the completion denominator (see adminBotAdminOwnedProfileFields, which
  // is empty at present -- `linkedin_urn` was its last entry and is now asked of the member like
  // any other field). An ordinary input rather than `disabled` or `readonly`, because a disabled
  // input cannot be focused, selected or pasted into: a member who had looked a value up somewhere
  // the help text sent them would have nowhere to put it, and could not copy the stored one out
  // either. Read-only fixes the copy half and not the paste half.
  if (field.adminOnly) {
    return html`
      <input
        class="input"
        name=${field.key}
        type="text"
        maxlength=${SHORT_TEXT_MAX_LENGTH}
        placeholder=${ifDefined(exampleFor(field))}
        .value=${currentValue}
        data-testid=${`profile-admin-only-${field.key}`}
      />
    `;
  }
  switch (field.type) {
    case "phone": {
      // Country first, then the local number: the prefix is the part people cannot recall, and a
      // list they pick from also spares the roster the four spellings of "+1 (416)".
      const { dial, local } = splitPhoneNumber(currentValue);
      return html`
        <span class="profile__phone">
          ${renderCountrySelect({ name: `${field.key}${PHONE_CODE_SUFFIX}`, value: dial })}
          <input
            class="input profile__phone-number"
            name=${field.key}
            type="tel"
            maxlength=${SHORT_TEXT_MAX_LENGTH}
            placeholder=${ifDefined(exampleFor(field))}
            .value=${local}
            autocomplete="off"
          />
        </span>
      `;
    }
    case "dropdown":
      return html`
        <select class="input" name=${field.key}>
          <option value="" ?selected=${!currentValue}></option>
          ${(field.options ?? []).map(
            (option) => html`
              <option value=${option} ?selected=${option === currentValue}>${option}</option>
            `,
          )}
        </select>
      `;
    case "multi_dropdown": {
      // A dropdown that opens checkboxes, rather than a `<select multiple>`: the list box hides how
      // many options there are behind a scroll and needs ctrl-click to pick a second one, which is
      // exactly the interaction somebody recording "PhD Student" and "Lab Manager" would never
      // guess at. Closed by default, because eleven boxes standing open are taller than the rest of
      // the identity group put together and read as eleven separate questions.
      const held = parseAdminBotMemberRoles(currentValue);
      return renderMultiSelectField({
        name: field.key,
        label: t(field.labelKey),
        placeholder: t("profile.basics.empty"),
        options: multiSelectOptionsFor(field.options ?? [], held),
        selected: new Set(held.map((entry) => entry.toLowerCase())),
        rootClass: "profile__multi",
        optionClass: "profile__multi-option",
        legacyOptionClass: "profile__multi-option--legacy",
        testId: `profile-multi-${field.key}`,
      });
    }
    case "paragraph":
      return html`
        <textarea
          class="input"
          name=${field.key}
          rows="3"
          maxlength=${field.maxLength ?? PARAGRAPH_MAX_LENGTH}
          placeholder=${ifDefined(exampleFor(field))}
          .value=${currentValue}
        ></textarea>
      `;
    case "month_day":
      return renderMonthDayControl(field.key, currentValue);
    case "month":
      // Preserve invalid legacy text; native month inputs silently clear it.
      return html`<input
        class="input"
        name=${field.key}
        type=${!currentValue || /^[0-9]{4}-(0[1-9]|1[0-2])$/.test(currentValue) ? "month" : "text"}
        pattern=${ifDefined(field.pattern)}
        .value=${currentValue}
        @change=${(event: Event) => (event.currentTarget as HTMLInputElement).reportValidity()}
      />`;
    case "date":
      return html`
        ${renderDateControl(
          html`<input class="input" name=${field.key} type="date" .value=${live(currentValue)} />`,
          currentValue,
        )}
      `;
    case "link":
      return html`
        <input
          class="input"
          name=${field.key}
          type="url"
          placeholder=${ifDefined(exampleFor(field))}
          .value=${currentValue}
          autocomplete="off"
        />
      `;
    case "numeric":
      return html`
        <input
          class="input"
          name=${field.key}
          type="number"
          min=${ifDefined(field.min)}
          max=${ifDefined(field.max)}
          placeholder=${ifDefined(exampleFor(field))}
          .value=${currentValue}
        />
      `;
    case "list":
      // Comma-separated, so it needs more room than a single short answer.
      return html`
        <input
          class="input"
          name=${field.key}
          type="text"
          maxlength=${PARAGRAPH_MAX_LENGTH}
          placeholder=${ifDefined(exampleFor(field))}
          .value=${currentValue}
          autocomplete="off"
        />
      `;
    case "short_text":
    default:
      return html`
        <input
          class="input"
          name=${field.key}
          list=${ifDefined(
            field.key === "location"
              ? "profile-city-options"
              : field.key === "affiliation"
                ? "profile-affiliation-options"
                : undefined,
          )}
          type="text"
          maxlength=${SHORT_TEXT_MAX_LENGTH}
          pattern=${ifDefined(field.pattern)}
          @change=${field.pattern
            ? (event: Event) => (event.currentTarget as HTMLInputElement).reportValidity()
            : nothing}
          placeholder=${ifDefined(exampleFor(field))}
          .value=${currentValue}
          autocomplete="off"
        />
        ${field.key === "location"
          ? html`<datalist id="profile-city-options">
              ${MEMBER_CITY_OPTIONS.map((option) => html`<option value=${option}></option>`)}
            </datalist>`
          : field.key === "affiliation"
            ? html`<datalist id="profile-affiliation-options">
                ${MEMBER_AFFILIATION_OPTIONS.map(
                  (option) => html`<option value=${option}></option>`,
                )}
              </datalist>`
            : nothing}
      `;
  }
}

// A field left blank never blocks saving or closing the editor -- see the "Done" handler below,
// which flushes and exits regardless of what's filled in. The dashboard warning and the daily
// Slack reminder are what actually follow up on a field that stays blank.
//
// The dot means "this one is required", not "this one is still empty. It therefore stays put once
// the field is answered: a mark that disappears on completion cannot be used to tell, at a glance,
// which fields the lab actually asks for -- and a member correcting an answer would have no way to
// see that the box they are about to clear is one they have to refill. Optional fields say so in
// words instead (see the label below).
function renderMandatoryMark(field: EditableField, _value: string) {
  // An admin-owned field says who fills it instead. Dotting it would chase the member for an
  // answer the form does not let them give.
  if (isOptionalMemberField(field) || field.adminOnly) {
    return nothing;
  }
  return html`<span class="profile__mandatory" aria-hidden="true"></span
    ><span class="sr-only">${t("profile.basics.mandatory")}</span>`;
}

// The record, always editable. There is no edit button and no read-only mode: this page is one
// person's own row in the roster, they are the only one who writes it, and the extra click only
// ever stood between them and a correction they had already decided to make. Every control commits
// itself a beat after typing stops, so the page holds no draft that can be lost by navigating away.
//
// Two things stay uneditable: the login email, which the lab governs and the closing line says so
// rather than a locked row nobody can act on, and the picture, which has its own upload control
// because a file is not a text field.
function renderBasics(state: AppViewState, member: LabMember, props: ProfileProps) {
  const commit = (form: HTMLFormElement) => () => {
    member.id && props.onSave(member.id, collectBasics(form));
    runAccountChecks(form, state);
  };
  // The explicit save. Autosave still does the work -- this button changes nothing about what is
  // written, only about when the member gets to decide it happened. A form that only ever saves
  // itself gives someone who has just corrected their phone number no way to *finish*: they either
  // wait out a debounce they cannot see or navigate away and hope. Pressing this cancels the
  // pending timer and commits immediately, so the toast is an answer to a deliberate act.
  const saveNow = (form: HTMLFormElement) => {
    if (basicsSaveTimer) {
      clearTimeout(basicsSaveTimer);
      basicsSaveTimer = undefined;
    }
    // Unconditional, unlike flushAutosave: with no pending timer that helper does nothing, and a
    // Save button that silently no-ops because the debounce already fired is the one outcome a
    // person pressing it cannot tell apart from a broken button.
    commit(form)();
  };
  return html`
    <section
      class="profile__section"
      data-testid="profile-basics"
      ?hidden=${!PROFILE_FIELD_GROUPS.some((group) => group.id === currentProfileView())}
    >
      <form
        class="profile__form"
        ${ref((element) => {
          if (element instanceof HTMLFormElement) {
            queueMicrotask(() => {
              if (element.isConnected) {
                runDriveChecks(element, state);
              }
            });
          }
        })}
        @submit=${(event: SubmitEvent) => event.preventDefault()}
        @input=${(event: Event) => {
          const form = event.currentTarget as HTMLFormElement;
          scheduleAutosave(
            basicsSaveTimer,
            (next) => {
              basicsSaveTimer = next;
            },
            commit(form),
          );
        }}
        @focusout=${(event: FocusEvent) => {
          const form = event.currentTarget as HTMLFormElement;
          if (!focusLeftForm(form, event)) {
            return;
          }
          // Leaving the form commits immediately rather than waiting out the debounce: the member
          // may be on their way to another tab, and a pending timer would not survive it.
          flushAutosave(
            basicsSaveTimer,
            (next) => {
              basicsSaveTimer = next;
            },
            commit(form),
          );
        }}
      >
        ${groupFields(EDITABLE_FIELDS.filter((field) => field.type !== "image")).map(
          (group) => html`
            <div
              class="profile__field-group"
              role="group"
              aria-label=${t(group.labelKey)}
              data-group=${group.id}
              ?hidden=${group.id !== currentProfileView()}
            >
              <div class="profile__field-grid">
                ${group.fields.map(
                  (field) => html`
                    ${field.key === "projects"
                      ? html`
                          <div class="profile__form-row">
                            <span class="profile__form-label">
                              ${fieldLabel(field.key)}${renderMandatoryMark(
                                field,
                                displayValue(member, field),
                              )}${renderFieldHelp(field)}
                            </span>
                            ${renderProjectChips(state, props)}
                          </div>
                        `
                      : renderProfileFormRow(state, member, field)}
                    ${field.key === "current_city"
                      ? html`${renderMapVisibilityRow(member)}${props.preciseLocation ===
                          undefined || props.preciseLocation === nothing
                          ? nothing
                          : html`<div
                              class="profile__form-row"
                              data-testid="profile-precise-location"
                            >
                              ${props.preciseLocation}
                            </div>`}`
                      : nothing}
                    <!-- A note and a checkbox about the field above, not a field of its own. It
                         used to be a profile__form-row wrapped in a label, which rendered the
                         explanation at label weight -- as loud as the questions around it -- and
                         put a two-line paragraph inside the checkbox's hit area, so trying to
                         select that text toggled the box. Now the sentence is an ordinary hint and
                         only the checkbox's own words sit inside the label. -->
                    ${field.key === "intake_form_url"
                      ? html`<div class="profile__intake-note">
                          <span class="profile__field-hint" data-testid="profile-intake-note"
                            >${t("profile.hints.intakeFormSearch")}</span
                          >
                          <label class="profile__intake-check">
                            <input
                              type="checkbox"
                              name="intake_form_unavailable"
                              .checked=${member.intake_form_unavailable === true}
                              @change=${(event: Event) => {
                                const input = event.currentTarget as HTMLInputElement;
                                const link = input.form?.querySelector<HTMLInputElement>(
                                  '[name="intake_form_url"]',
                                );
                                if (input.checked && link) link.value = "";
                              }}
                            />
                            <span>${t("profile.hints.intakeFormUnavailable")}</span>
                          </label>
                        </div>`
                      : nothing}
                  `,
                )}
              </div>
            </div>
          `,
        )}
        <div class="profile__form-actions">
          <span class="profile__autosave-hint">${t("profile.basics.autosaveHint")}</span>
          <button
            type="button"
            class="btn primary"
            data-testid="profile-basics-save"
            @click=${(event: Event) => {
              const button = event.currentTarget as HTMLButtonElement;
              const form = button.closest("form");
              if (form instanceof HTMLFormElement) {
                saveNow(form);
              }
            }}
          >
            ${t("profile.basics.save")}
          </button>
        </div>
      </form>
    </section>
  `;
}

// One instrument for "what does the lab still need from me".
//
// This page used to state that fact twice -- a percentage ring up here and a progress bar down in
// the blanks card -- computed in two places from the same numbers, so the two could disagree for
// the beat an autosave was in flight, and neither told you anything the other did not. The ring
// won because it sits with the identity, and it now carries the detail the bar never had: one tick
// per required field, in the order the groups appear below, split by group. A run of empty ticks
// says *which* part of the record is thin, not just how thin it is.
//
// The ticks are decoration to a screen reader on purpose. The accessible read is the same
// "{count} of {total}" sentence the bar used to carry, and the fields themselves -- with their
// required marks -- are the real interface for acting on it.
/**
 * Whether the lab is still waiting on this member's term timeline.
 *
 * The same rule the service's reminder applies (membersNeedingProfileAttention), read here so the
 * page cannot claim somebody is finished while the sweep still has a reason to write to them.
 */
function timelineStillShort(member: LabMember): boolean {
  const entries =
    (member.availability?.length ?? 0) +
    (member.time_off?.length ?? 0) +
    (member.milestones?.length ?? 0) +
    (member.trips?.length ?? 0);
  return isAdminBotFullMember(member as never) && entries < adminBotTimelineEntryTarget;
}

function renderCompletionLedger(member: LabMember, state?: AppViewState) {
  const blanks = new Set(blankFields(member).map((field) => field.key));
  const total = requiredFieldCount();
  const done = total - blanks.size;
  const percent = total > 0 ? Math.round((done / total) * 100) : 0;
  // Same filter as `total` above. Ticking every non-optional field instead drew one tick more than
  // the count claimed, and the extra was the admin-owned URN -- which, never being in `blanks`,
  // always drew as filled whether or not the lab had supplied it.
  const groups = PROFILE_FIELD_GROUPS.map((group) => ({
    id: group.id,
    fields: EDITABLE_FIELDS.filter(
      (field) => isMemberAnswerable(field) && field.group === group.id,
    ),
  })).filter((group) => group.fields.length > 0);
  return html`
    <div
      class=${`profile__completeness ${percent === 100 ? "profile__completeness--done" : ""}`}
      role="img"
      aria-label=${t("profile.blanks.summary", { count: String(done), total: String(total) })}
      title=${t("profile.completeness.hint")}
    >
      <div class="profile__completeness-copy">
        <span class="profile__completeness-percent">${percent}%</span>
        <span class="profile__completeness-label">${t("profile.completeness.label")}</span>
      </div>
      <div class="profile__ledger" aria-hidden="true" data-testid="profile-ledger">
        ${groups.map(
          (group) => html`
            <span class="profile__ledger-group">
              ${group.fields.map(
                (field) => html`<span
                  class=${`profile__tick ${
                    blanks.has(field.key) ? "profile__tick--blank" : "profile__tick--filled"
                  }`}
                  title=${fieldLabel(field.key)}
                ></span>`,
              )}
            </span>
          `,
        )}
      </div>
    </div>
    ${percent === 100 && timelineStillShort(member)
      ? html`<p class="profile__completeness-pending" data-testid="profile-timeline-pending">
          ${t("profile.completeness.timelinePending")}
          ${state
            ? html`<button
                type="button"
                class="btn btn--sm"
                @click=${() => state.setTab("adminbotTimeAvailability")}
              >
                ${t("profile.completeness.timelineAction")}
              </button>`
            : nothing}
        </p>`
      : nothing}
  `;
}

// Lives in the identity card rather than its own section -- badges are a fact about the person
// the header is already introducing, the same way a LinkedIn/GitHub header shows them inline
// rather than in a separate scroll-to section.
/**
 * Whether the member has been active in Slack lately, beside their name.
 *
 * Three states, not two. "Unknown" is the honest answer before the sweep has ever measured this
 * member -- and for anyone whose Slack account the roster has not linked -- so it renders nothing
 * at all. Showing "Inactive" there would be an accusation drawn from missing data rather than from
 * silence, and on a page whose whole job is telling you what the lab knows about you, that is the
 * one thing it must not get wrong.
 */
function renderSlackActivity(member: LabMember) {
  const activity = adminBotSlackActivityOf({
    slack_user_id: member.slack_user_id as string | undefined,
    slack_messages_7d: member.slack_messages_7d as number | undefined,
    slack_activity_checked_at: member.slack_activity_checked_at as string | undefined,
  });
  if (activity === "unknown") {
    return nothing;
  }
  const count = Number(member.slack_messages_7d ?? 0);
  return html`
    <span
      class="profile__activity"
      data-activity=${activity}
      data-testid="profile-slack-activity"
      title=${t(`profile.activity.${activity}Detail`, {
        count: String(count),
        days: String(adminBotSlackActivityWindowDays),
        threshold: String(adminBotSlackActivityThreshold),
      })}
    >
      <span class="profile__activity-dot" aria-hidden="true"></span>
      ${t(`profile.activity.${activity}`)}
    </span>
  `;
}

function renderBadges(state: AppViewState, member: LabMember) {
  const computed = badgesFor(state, member);
  const assigned = ((member.assigned_badges ?? []) as AssignedBadge[]).toSorted(
    (left, right) =>
      left.sort_order - right.sort_order ||
      left.category.localeCompare(right.category) ||
      left.name.localeCompare(right.name),
  );
  if (!assigned.length && !computed.length) {
    return html`<p class="profile__badges-empty">${t("profile.badges.empty")}</p>`;
  }
  return html`
    <div class="profile__badges" data-testid="profile-badges">
      ${assigned.map(
        (badge) => html`<span class="profile-badge profile-badge--managed" tabindex="0">
          <span class="profile-badge__icon" aria-hidden="true"
            >${adminBotBadgeEmoji(badge.name)}</span
          >
          <span>${badgeCountLabel(badge)}</span>
          <span class="profile-badge__popover" role="tooltip">
            <strong>${badge.category}</strong>
            <span>${badge.description}</span>
            ${badge.criteria_url
              ? html`<a
                  class="profile-badge__link"
                  href=${badge.criteria_url}
                  target=${EXTERNAL_LINK_TARGET}
                  rel=${buildExternalLinkRel()}
                  >${t("profile.badges.criteriaLink")}</a
                >`
              : nothing}
          </span>
        </span>`,
      )}
      ${computed.map(
        (badge) => html`<span class="profile-badge">
          <span class="profile-badge__icon" aria-hidden="true"
            >${adminBotBadgeEmoji(badge.split(" · ")[0])}</span
          >
          ${badge}
        </span>`,
      )}
    </div>
  `;
}

// Keep earned badge details near the member identity, ahead of profile fields.
// No badges yet: no section. An empty heading is one more thing to read that says nothing.
function renderBadgesSection(state: AppViewState, member: LabMember) {
  if (!member.assigned_badges?.length && !badgesFor(state, member).length) {
    return nothing;
  }
  return html`
    <section class="profile__section" data-testid="profile-badges-section">
      <h2 class="profile__section-title">${t("profile.badges.title")}</h2>
      <p class="profile__section-subtitle">${t("profile.badges.subtitle")}</p>
      ${renderBadges(state, member)}
    </section>
  `;
}

/**
 * Propose a badge the catalogue does not have.
 *
 * Nominating and suggesting are deliberately two forms rather than one with a "something else"
 * option. They ask different questions -- who should hold this, versus what should exist -- they
 * are decided on different evidence, and only one of them changes lab vocabulary. Folding them
 * together would put the rarer, heavier action in front of everybody filing the common one.
 *
 * Shut by default, behind one button, for the same reason: most visits to this page are not this.
 * Open, it is the badge's own fields plus the argument for it, because an admin approving this
 * creates the badge exactly as written -- see submitBadgeSuggestion, which validates the fields
 * here rather than at approval so nothing reaches the queue that cannot be accepted.
 */
function renderBadgeSuggestion(state: AppViewState, props: ProfileProps) {
  const open = state.profileBadgeSuggestOpen === true;
  const busy = state.badgeSuggestionBusy === true;
  const mine = state.adminBotBadgeSuggestions ?? [];
  const pending = mine.filter((suggestion) => suggestion.status === "pending");
  const decided = mine.filter((suggestion) => suggestion.status !== "pending");
  return html`
    <section class="profile__section" data-testid="profile-badge-suggestions">
      <h2 class="profile__section-title">${t("profile.badges.suggestTitle")}</h2>
      <p class="profile__section-subtitle">${t("profile.badges.suggestHint")}</p>
      <div class="profile__form-actions">
        <button
          class="btn btn--sm"
          type="button"
          data-testid="profile-badge-suggest-toggle"
          aria-expanded=${open ? "true" : "false"}
          @click=${() => props.onToggleBadgeSuggestForm?.(!open)}
        >
          ${t(open ? "profile.badges.suggestClose" : "profile.badges.suggestOpen")}
        </button>
      </div>
      ${state.badgeSuggestionNotice
        ? html`<div
            class="callout ${state.badgeSuggestionNotice.kind === "error" ? "danger" : "success"}"
            role="status"
            data-testid="profile-badge-suggest-notice"
          >
            ${state.badgeSuggestionNotice.text}
          </div>`
        : nothing}
      ${open
        ? html`<form
            class="profile-badge-form"
            data-testid="profile-badge-suggest-form"
            @submit=${(event: Event) => {
              event.preventDefault();
              const data = new FormData(event.currentTarget as HTMLFormElement);
              const text = (key: string) => String(data.get(key) ?? "").trim();
              const criteriaUrl = text("criteria_url");
              const tier = text("tier");
              props.onSubmitBadgeSuggestion?.({
                category: text("category"),
                name: text("name"),
                description: text("description"),
                rationale: text("rationale"),
                // Left off rather than sent empty: the service treats an absent optional field and
                // a blank one the same way, and an absent one keeps the stored record clean.
                ...(criteriaUrl ? { criteria_url: criteriaUrl } : {}),
                ...(tier ? { tier } : {}),
              });
            }}
          >
            <label class="profile__form-row">
              <span class="profile__form-label"
                >${t("profile.badges.suggestName")}
                <span class="profile__mandatory" aria-hidden="true"></span
                ><span class="sr-only">${t("profile.basics.mandatory")}</span></span
              >
              <input
                class="input"
                name="name"
                type="text"
                maxlength=${SHORT_TEXT_MAX_LENGTH}
                placeholder=${t("profile.badges.suggestNamePlaceholder")}
                ?disabled=${busy}
                required
              />
            </label>
            <label class="profile__form-row">
              <span class="profile__form-label"
                >${t("profile.badges.suggestCategory")}
                <span class="profile__mandatory" aria-hidden="true"></span
                ><span class="sr-only">${t("profile.basics.mandatory")}</span></span
              >
              <input
                class="input"
                name="category"
                type="text"
                list="profile-badge-categories"
                maxlength=${SHORT_TEXT_MAX_LENGTH}
                placeholder=${t("profile.badges.suggestCategoryPlaceholder")}
                ?disabled=${busy}
                required
              />
              <!-- The categories already in use, offered rather than enforced: a suggestion that
                   needs a new category is exactly the kind this form exists for. -->
              <datalist id="profile-badge-categories">
                ${[
                  ...new Set((state.adminBotBadgeDefinitions ?? []).map((badge) => badge.category)),
                ]
                  .toSorted()
                  .map((category) => html`<option value=${category}></option>`)}
              </datalist>
              <span class="profile__field-hint">${t("profile.badges.suggestCategoryHint")}</span>
            </label>
            <label class="profile__form-row">
              <span class="profile__form-label"
                >${t("profile.badges.suggestDescription")}
                <span class="profile__mandatory" aria-hidden="true"></span
                ><span class="sr-only">${t("profile.basics.mandatory")}</span></span
              >
              <input
                class="input"
                name="description"
                type="text"
                maxlength=${ADMINBOT_BADGE_DESCRIPTION_MAX}
                placeholder=${t("profile.badges.suggestDescriptionPlaceholder")}
                ?disabled=${busy}
                required
              />
              <span class="profile__field-hint">${t("profile.badges.suggestDescriptionHint")}</span>
            </label>
            <label class="profile__form-row">
              <span class="profile__form-label">${t("profile.badges.suggestTier")}</span>
              <input
                class="input"
                name="tier"
                type="text"
                maxlength=${SHORT_TEXT_MAX_LENGTH}
                placeholder=${t("profile.badges.suggestTierPlaceholder")}
                ?disabled=${busy}
              />
              <span class="profile__field-hint">${t("profile.badges.suggestTierHint")}</span>
            </label>
            <label class="profile__form-row">
              <span class="profile__form-label">${t("profile.badges.suggestCriteria")}</span>
              <input class="input" name="criteria_url" type="url" ?disabled=${busy} />
            </label>
            <label class="profile__form-row">
              <span class="profile__form-label"
                >${t("profile.badges.suggestRationale")}
                <span class="profile__mandatory" aria-hidden="true"></span
                ><span class="sr-only">${t("profile.basics.mandatory")}</span></span
              >
              <textarea
                class="input adminbot-badge-textarea--compact"
                name="rationale"
                rows="2"
                maxlength=${ADMINBOT_BADGE_RATIONALE_MAX}
                placeholder=${t("profile.badges.suggestRationalePlaceholder")}
                ?disabled=${busy}
                required
              ></textarea>
            </label>
            <div class="profile__form-actions">
              <button class="btn primary" type="submit" ?disabled=${busy}>
                ${t("profile.badges.suggestButton")}
              </button>
            </div>
          </form>`
        : nothing}
      ${pending.length
        ? html`<div class="profile-badge-nominations">
            <h3 class="profile__group-title">${t("profile.badges.suggestionsTitle")}</h3>
            ${renderSuggestionList(pending)}
          </div>`
        : nothing}
      ${decided.length
        ? html`<details class="adminbot-fold" data-testid="profile-badge-suggestions-past">
            <summary>Past suggestions (${decided.length})</summary>
            ${renderSuggestionList(decided)}
          </details>`
        : nothing}
    </section>
  `;
}

// Pending suggestions are still waiting on someone, so they stay in view. Decided ones are history:
// kept one click away, not in the way of the page.
function renderSuggestionList(suggestions: NonNullable<AppViewState["adminBotBadgeSuggestions"]>) {
  return html`<ul class="profile-badge-nominations__list">
    ${suggestions.map(
      (suggestion) => html`<li
        class="profile-badge-nominations__item"
        data-testid="profile-badge-suggestion"
      >
        <div class="profile-badge-nominations__head">
          <span class="profile-badge">
            <span class="profile-badge__icon" aria-hidden="true">${icons.spark}</span>
            ${suggestion.tier ? `${suggestion.name} · ${suggestion.tier}` : suggestion.name}
          </span>
          <span class=${`ab-chip ab-chip--${suggestion.status}`}>
            ${t(`profile.badges.status.${suggestion.status}`)}
          </span>
        </div>
        <div>${suggestion.description}</div>
        <div class="profile-badge-nominations__meta">
          <span>${suggestion.category}</span>
          ${nominationMeta("submittedAt", suggestion.created_at)}
          ${nominationMeta("decidedAt", suggestion.decided_at)}
          <!-- Says what approval actually did. "Approved" alone leaves somebody
                         wondering whether the badge exists yet. -->
          ${suggestion.created_badge_id
            ? html`<span>${t("profile.badges.suggestionAdded")}</span>`
            : nothing}
        </div>
      </li>`,
    )}
  </ul>`;
}

function nominationMeta(labelKey: "submittedAt" | "decidedAt", value: string | undefined) {
  if (!value) {
    return nothing;
  }
  const parsed = new Date(value);
  const text = Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString();
  return html`<span>${t(`profile.badges.${labelKey}`, { date: text })}</span>`;
}

/**
 * The nomination form. Past and pending nominations are not listed on the profile.
 *
 * It used to be self-only, which quietly made the board a record of what people were willing to
 * claim about themselves. Most of what these badges recognise is somebody else's to notice -- the
 * colleague who caught the error in your paper is not the person who writes that up -- so the form
 * now opens with who it is about, defaulting to the viewer so the self case still costs no clicks.
 * Nothing about approval changes: it is still an admin who decides.
 */
function renderBadgeSelfNomination(state: AppViewState, member: LabMember, props: ProfileProps) {
  const nominee = badgeNominee(state, member);
  const forSelf = nominee.id === member.id;
  const nomineeName = nominee.name ?? nominee.id ?? "";
  const available = availableBadgeDefinitions(state, nominee);
  // Alumni are on the roster and can absolutely be nominated for something they did; only the
  // viewer is filtered out, because they are already the default and a picker that lists you twice
  // is a picker that reads as broken.
  // A roster row with no id is not addressable, so it is dropped rather than offered as an option
  // that cannot be submitted; a row with no name falls back to its id, which is at least searchable.
  const rosterOptions = ((state.adminBotData?.members ?? []) as LabMember[])
    .flatMap((row) =>
      row.id && row.id !== member.id
        ? [{ id: row.id, name: row.name ?? row.id, ...(row.email ? { hint: row.email } : {}) }]
        : [],
    )
    .toSorted((left, right) => left.name.localeCompare(right.name));
  return html`
    <section class="profile__section" data-testid="profile-badge-nominations">
      <!-- Folded like the suggestion form below: most visits are not to nominate. It opens by
           itself when somebody else was picked, e.g. from a "nominate" link on their profile. -->
      <details class="adminbot-fold" ?open=${!forSelf}>
        <summary class="profile__section-title">${t("profile.badges.nominateTitle")}</summary>
        <p class="profile__section-subtitle">${t("profile.badges.nominateHint")}</p>
        <div class="profile__form-row" data-testid="profile-badge-nominee">
          <span class="profile__form-label">${t("profile.badges.nominateWho")}</span>
          <div class="profile-badge-nominee">
            <button
              class=${`btn btn--sm ${forSelf ? "primary" : ""}`}
              type="button"
              data-testid="profile-badge-nominee-self"
              ?disabled=${state.profileBadgeBusy}
              @click=${() => props.onPickBadgeNominee?.("")}
            >
              ${t("profile.badges.nominateSelf")}
            </button>
            ${renderMemberSelect({
              options: rosterOptions,
              value: forSelf ? "" : (nominee.id ?? ""),
              placeholder: t("profile.badges.nominateSearch"),
              label: t("profile.badges.nominateWho"),
              disabled: state.profileBadgeBusy,
              onPick: (memberId: string) => props.onPickBadgeNominee?.(memberId),
              onOpen: () => props.onOpenBadgeNominee?.(),
            })}
          </div>
          ${state.adminBotRosterLoading
            ? html`<p class="profile__section-subtitle" role="status">Loading lab members…</p>`
            : state.adminBotRosterError
              ? html`<p class="profile__section-subtitle" role="alert">
                  Could not load lab members.
                  <button
                    class="btn btn--sm"
                    type="button"
                    @click=${() => props.onOpenBadgeNominee?.()}
                  >
                    Try again
                  </button>
                </p>`
              : nothing}
          ${forSelf
            ? nothing
            : html`<p class="profile__section-subtitle" data-testid="profile-badge-nominee-name">
                ${t("profile.badges.nominateFor", { name: nomineeName })}
              </p>`}
        </div>
        ${state.profileBadgeNotice
          ? html`<div
              class="callout ${state.profileBadgeNotice.kind === "error" ? "danger" : "success"}"
              role="status"
            >
              ${state.profileBadgeNotice.text}
            </div>`
          : nothing}
        ${available.length
          ? html`<form
              class="profile-badge-form"
              @submit=${(event: Event) => {
                event.preventDefault();
                const form = event.currentTarget as HTMLFormElement;
                props.onSubmitBadgeNomination?.(
                  String(new FormData(form).get("badge_id") ?? ""),
                  String(new FormData(form).get("evidence") ?? ""),
                  forSelf ? undefined : nominee.id,
                );
              }}
            >
              <div class="profile__form-row">
                <span class="profile__form-label">${t("profile.badges.nominateSelect")}</span>
                <div class="profile-badge-picker">
                  ${available.map(
                    (badge) => html`
                      <label
                        class="profile-badge-picker__card"
                        data-testid="profile-badge-picker-card"
                      >
                        <input
                          type="radio"
                          name="badge_id"
                          class="sr-only"
                          value=${badge.id}
                          ?disabled=${state.profileBadgeBusy}
                          required
                        />
                        <span class="profile-badge-picker__title">
                          ${assignedBadgeLabel(badge)}
                        </span>
                        <p class="profile-badge-picker__description">${badge.description}</p>
                      </label>
                    `,
                  )}
                </div>
              </div>
              <label class="profile__form-row">
                <span class="profile__form-label"
                  >${t("profile.badges.nominateEvidence")}
                  <span class="profile__mandatory" aria-hidden="true"></span
                  ><span class="sr-only">${t("profile.basics.mandatory")}</span></span
                >
                <textarea
                  class="input adminbot-badge-textarea--compact"
                  name="evidence"
                  rows="1"
                  ?disabled=${state.profileBadgeBusy}
                  required
                ></textarea>
              </label>
              <div class="profile__form-actions">
                <button class="btn primary" type="submit" ?disabled=${state.profileBadgeBusy}>
                  ${t("profile.badges.nominateButton")}
                </button>
              </div>
            </form>`
          : html`<p class="profile__badges-empty">
              ${forSelf
                ? t("profile.badges.nominateNoneAvailable")
                : t("profile.badges.nominateNoneAvailableFor", { name: nomineeName })}
            </p>`}
      </details>
    </section>
  `;
}

// The Slack photo rules and the polish controls that act on them.
//
// Its own section, directly after the record: the rules are reference a member reads once and the
// polish controls are a real action, which is more than a card in the suggestions stack carries.
// It sits after the fields rather than before them so the thing people came to this page to do is
// still the first thing they meet.
//
// A note, not a warning. There is a photo review pass on the service
// (`/profile-photo/review/run`) that can DM members whose photo misses the guidelines, and it is
// deliberately left off the cron manifest: a headshot is not a deadline, and chasing people about
// how they look is a worse trade than letting them read the rules when they are already on the
// page that changes them. So a member meets these guidelines by visiting their own profile, and
// the assessment block below renders only when a review actually ran -- its absence is the normal
// case and says nothing, rather than reading as a check still pending.
function renderPhotoCompliance(state: AppViewState, member: LabMember, props: ProfileProps) {
  const review = member.profile_photo_review;
  const assessment = review?.assessment;
  const variants = review?.variants ?? [];
  const selectedId = review?.selected_variant_id;
  // A photo that passed has nothing left to do here, unless polished options are waiting for a pick.
  const waitingForPick = variants.length > 0 && !selectedId;
  if (assessment?.compliant && !waitingForPick && !state.adminBotPhotoPolishBusy) {
    return nothing;
  }
  return html`
    <section class="profile__section" data-testid="profile-photo-guidelines">
      <h2 class="profile__section-title">Slack profile photo guidelines</h2>
      <p>
        We directly link member photos from Slack on team/collaborator pages and the lab public
        website, so a professional profile photo is strongly recommended.
      </p>
      <!-- The rules are reference; they open by themselves when the last look found a problem. -->
      <details
        class="adminbot-fold"
        data-testid="profile-photo-rules"
        ?open=${Boolean(assessment && !assessment.compliant)}
      >
        <summary>What makes a good photo</summary>
        <ul>
          <li>Big enough headshot.</li>
          <li>Face clearly visible, preferably front-facing.</li>
          <li>
            Clean background (blurred, single color, or at least easy to convert with a background
            remover).
          </li>
        </ul>
        <p>
          How-To: use portrait mode with a high-quality back camera and have someone take the photo.
          You can blur/change the background in phone editors, or use
          <a
            href="https://www.remove.bg/"
            target=${EXTERNAL_LINK_TARGET}
            rel=${buildExternalLinkRel()}
            >remove.bg</a
          >. Chest-up framing with shoulders usually works best.
        </p>
      </details>
      ${assessment
        ? html`
            <p>
              <strong>Last look at your photo:</strong>
              ${assessment.compliant ? "matches the guidelines" : "could be improved"}
              (${assessment.source === "ai"
                ? "checked by AI"
                : "automatic check"})${assessment.summary ? ` - ${assessment.summary}` : ""}
            </p>
            ${assessment.issues.length
              ? html`<p><strong>What stood out:</strong> ${assessment.issues.join(", ")}</p>`
              : nothing}
          `
        : nothing}
      <div class="profile__form-actions">
        <button
          type="button"
          class="btn"
          ?disabled=${state.adminBotPhotoPolishBusy}
          @click=${() => props.onPolishPhoto?.()}
        >
          ${state.adminBotPhotoPolishBusy
            ? "Polishing..."
            : "Polish my current Slack photo with AI"}
        </button>
      </div>
      ${variants.length
        ? html`
            <div class="profile__field-group">
              <h3 class="profile__group-title">AI polished options</h3>
              <div class="profile__field-grid">
                ${variants
                  .slice()
                  .reverse()
                  .map(
                    (variant) => html`
                      <div class="profile-field">
                        <dt class="profile-field__label">
                          ${variant.id === selectedId ? "Selected for Slack" : "Candidate"}
                        </dt>
                        <dd class="profile-field__value">
                          <img
                            class="profile__upload-preview"
                            src=${variant.image_data_url}
                            alt=""
                          />
                          <div class="profile__form-actions">
                            <button
                              type="button"
                              class="btn btn--sm"
                              ?disabled=${state.adminBotPhotoApplyBusy || variant.id === selectedId}
                              @click=${() => props.onApplyPolishedPhoto?.(variant.id)}
                            >
                              ${variant.id === selectedId
                                ? "Applied"
                                : state.adminBotPhotoApplyBusy
                                  ? "Applying..."
                                  : "Use this photo for Slack"}
                            </button>
                          </div>
                          ${variant.note ? html`<p>${variant.note}</p>` : nothing}
                        </dd>
                      </div>
                    `,
                  )}
              </div>
            </div>
          `
        : nothing}
    </section>
  `;
}

// A line pointing at Getting Started, not the checklist itself.
//
// This page used to end in two stacked versions of the same list: an "Onboarding steps" section
// that only linked out, and under it the folded checklist that was the only place a step could be
// ticked off. Both live on the Getting Started tab now, which is a tracker rather than an appendix
// to a page somebody edits every week. What stays here is the one fact a member reading their own
// record wants: whether anything is still waiting on them.
function renderOnboardingPointer(state: AppViewState, props: ProfileProps) {
  const steps = state.adminBotOnboarding?.steps ?? [];
  if (!steps.length) {
    return nothing;
  }
  const outstanding = steps.filter((step) => step.status !== "complete").length;
  // A finished checklist needs nothing from the member, so the pointer goes with it.
  if (!outstanding) {
    return nothing;
  }
  return html`
    <section
      class="profile__section profile__onboarding-pointer"
      data-testid="profile-onboarding-pointer"
    >
      <div class="profile__onboarding-pointer-copy">
        <h2 class="profile__section-title">${t("tabs.gettingStarted")}</h2>
        <p class="profile__onboarding-pointer-line">
          ${outstanding
            ? t("gettingStarted.profilePointer", { count: String(outstanding) })
            : t("gettingStarted.profilePointerDone")}
        </p>
      </div>
      <button
        type="button"
        class="btn ${outstanding ? "primary" : ""} profile__onboarding-pointer-action"
        data-testid="profile-onboarding-pointer-open"
        @click=${() => props.onNavigateToTab?.("gettingStarted")}
      >
        ${t("gettingStarted.open")}
      </button>
    </section>
  `;
}

// A picture when there is one, initials when there is not -- never an empty circle.
// The picture is its own edit control: hovering (or tabbing to) it reveals a pencil, and the whole
// circle is the file picker. Discoverable where the thing being changed already is, rather than in
// a form field somewhere below it.
function renderAvatar(state: AppViewState, member: LabMember, name: string, props: ProfileProps) {
  const src = String(member.avatar_url ?? "").trim();
  return html`
    <label class="profile__avatar-slot" title=${t("profile.picture.edit")}>
      <span class="sr-only">${t("profile.picture.edit")}</span>
      ${src
        ? html`<img class="profile__avatar profile__avatar--photo" src=${src} alt="" />`
        : html`<span class="profile__avatar" aria-hidden="true">
            ${name.slice(0, 1).toUpperCase()}
          </span>`}
      <span class="profile__avatar-overlay" aria-hidden="true">${icons.penLine}</span>
      <input
        class="sr-only"
        type="file"
        accept="image/*"
        data-testid="profile-avatar-upload"
        @change=${(event: Event) => void acceptAvatarFile(state, member, props, event)}
      />
    </label>
  `;
}

function renderLinks(member: LabMember) {
  const cv = String(member.cv_url ?? "").trim();
  const socials = SOCIAL_FIELDS.map((field) => ({
    label: t(field.labelKey),
    href: String(member[field.key] ?? "").trim(),
  })).filter((link) => link.href);
  const site = String(member.personal_website ?? "").trim();
  const openReviewId = String(member.openreview_id ?? "").trim();
  if (!cv && !socials.length && !site && !openReviewId) {
    return nothing;
  }
  const link = (label: string, href: string, strong = false) => {
    if (!/^https?:\/\//iu.test(href)) {
      return html`<span class="profile__link">${label}: ${href}</span>`;
    }
    return html`
      <a
        class=${`profile__link ${strong ? "profile__link--strong" : ""}`}
        href=${href}
        target=${EXTERNAL_LINK_TARGET}
        rel=${buildExternalLinkRel()}
        >${label}</a
      >
    `;
  };
  return html`
    <span class="profile__links" data-testid="profile-links">
      ${cv ? link(t("profile.social.cv"), cv, true) : nothing}
      ${site ? link(t("profile.social.website"), site) : nothing}
      ${socials.map((social) => link(social.label, social.href))}
      ${openReviewId
        ? link(
            t("profile.social.openreview"),
            `https://openreview.net/profile?id=${encodeURIComponent(openReviewId)}`,
          )
        : nothing}
    </span>
  `;
}

// The toast rides the same notice the controller already sets when an autosave request
// resolves (see saveAdminBotOwnProfile), so it reflects a real completed write rather than
// firing optimistically the moment a keystroke schedules one. It self-clears after a beat so a
// page full of autosaving fields doesn't leave a permanent banner sitting on screen.
const SAVE_TOAST_MS = 2600;
let toastNoticeText: string | null = null;
let toastDismissTimer: ReturnType<typeof setTimeout> | undefined;

export function resetProfileSessionState(): void {
  profileView = null;
  if (basicsSaveTimer) {
    clearTimeout(basicsSaveTimer);
    basicsSaveTimer = undefined;
  }
  for (const controller of accountCheckAborts.values()) {
    controller.abort();
  }
  accountCheckAborts.clear();
  accountCheckedValues.clear();
  takePendingFieldFocus();
  if (toastDismissTimer) {
    clearTimeout(toastDismissTimer);
    toastDismissTimer = undefined;
  }
  toastNoticeText = null;
}
onViewSessionReset(resetProfileSessionState);

function renderSaveToast(state: AppViewState) {
  const notice = state.adminBotNotice;
  if (!notice) {
    toastNoticeText = null;
    return nothing;
  }
  if (notice.text !== toastNoticeText) {
    toastNoticeText = notice.text;
    if (toastDismissTimer) {
      clearTimeout(toastDismissTimer);
      toastDismissTimer = undefined;
    }
    // Only a success self-clears. A rejected save leaves the record different from what is on
    // screen, and the message names the field to fix -- a notice that erases itself after a beat
    // is one a member reading another part of the page never sees at all.
    if (notice.kind === "success") {
      toastDismissTimer = setTimeout(() => {
        toastDismissTimer = undefined;
        if (state.adminBotNotice?.text === notice.text) {
          state.adminBotNotice = null;
        }
      }, SAVE_TOAST_MS);
    }
  }
  return html`
    <div
      class="profile__toast profile__toast--${notice.kind}"
      role="status"
      aria-live="polite"
      data-testid="profile-save-toast"
    >
      ${notice.kind === "success" ? t("profile.toast.saved") : notice.text}
    </div>
  `;
}

function renderProfileViews(state: AppViewState, member: LabMember) {
  const blanks = blankFields(member);
  return renderPageViews({
    label: "Profile",
    testId: "profile-views",
    views: PROFILE_VIEWS.map((view) => ({
      id: view.id,
      label: view.label,
      count: blanks.filter((field) => field.group === view.id).length,
    })),
    active: currentProfileView(),
    onSelect: (view) => {
      profileView = view;
      (state as AppViewState & { requestUpdate?: () => void }).requestUpdate?.();
    },
  });
}

/** What sits under the basics form on each part: the extras that belong to that part. */
function renderProfileView(state: AppViewState, member: LabMember, props: ProfileProps) {
  switch (currentProfileView()) {
    case "identity":
      return html`${renderOnboardingPointer(state, props)}
        <adminbot-practice-switch></adminbot-practice-switch>`;
    case "photo":
      return renderPhotoCompliance(state, member, props);
    case "badges":
      return html`${renderBadgesSection(state, member)}
      ${props.badgesDisabled
        ? nothing
        : html`${renderBadgeSelfNomination(state, member, props)}
          ${renderBadgeSuggestion(state, props)}`}`;
    default:
      return nothing;
  }
}

export function renderProfile(state: AppViewState, props: ProfileProps) {
  const member = findOwnMember(state);
  if (!member) {
    return html`<p class="profile__empty">${t("profile.blanks.signInRequired")}</p>`;
  }
  const name = member.name?.trim() || member.email?.trim() || "";
  consumePendingFieldFocus();
  return html`
    <div class="profile">
      ${renderSaveToast(state)}
      <header class="profile__hero">
        ${renderAvatar(state, member, name, props)}
        <div class="profile__identity-copy">
          <div class="profile__identity-top">
            <span class="profile__name">${name}</span>
            ${renderMemberBadgeSymbols(member.assigned_badges ?? [])}
            <!-- One pill per role. Somebody who is both a PhD student and the lab manager reads as
                 two facts about them, where a single pill holding "PhD Student, Lab Manager" reads
                 as one oddly punctuated job title. -->
            ${parseAdminBotMemberRoles(member.role).map(
              (role) => html`<span class="profile__role-pill">${role}</span>`,
            )}
            ${renderSlackActivity(member)}
          </div>
          <span class="profile__email">${member.email?.trim() ?? ""}</span>
          ${renderLinks(member)}
        </div>
        ${renderCompletionLedger(member, state)}
      </header>
      ${renderProfileViews(state, member)}
      <div class="profile__view" role="tabpanel" data-view=${currentProfileView()}>
        ${renderBasics(state, member, props)} ${renderProfileView(state, member, props)}
      </div>
      <!-- Who has been in this record. Last, and shut: it is history about the fields above, and
           the answer to a question somebody asks occasionally rather than on every visit. Since
           "view as" landed, an admin editing this profile is a thing that happens, and this is
           where a member can see that it did. -->
      ${renderRecentEdits({
        // Optional-chained for the reason the paper card is: this view is rendered against
        // partial state doubles in tests and against a host that may predate the field.
        ...(state.adminBotRecentEdits?.[recentEditsKey("member", member.id)] ?? EMPTY_RECENT_EDITS),
        subject: "member",
        onOpen: () => props.onLoadRecentEdits?.("member", member.id),
      })}
    </div>
  `;
}
