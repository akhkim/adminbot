import { t } from "../../../i18n/index.ts";
import { resolveAdvertisedGatewayUrl } from "../../advertised-gateway-url.ts";
import { clearDeviceAuthToken, storeDeviceAuthToken } from "../../device-auth.ts";
import { loadOrCreateDeviceIdentity } from "../../device-identity.ts";
import { forgetPageScroll } from "../../loading/page-scroll.ts";
import { clearSignedOutView, goToSignedOutView } from "../../signed-out-view.ts";
import type { UiSettings } from "../../storage.ts";
import {
  type MemberSession,
  type SignupProfile,
  changeMemberPassword,
  claimMember,
  confirmPasswordReset,
  issueDeviceToken,
  loginMember,
  requestPasswordReset,
  signupMember,
  startImpersonation,
} from "../api/auth.ts";
import { setOnboardingStep } from "../api/onboarding.ts";
import { acknowledgeOnboardingStep } from "../api/profile.ts";
import { forgetAdminQueues } from "../controllers/admin-queues.ts";
import {
  createEmptyAdminBotDashboardData,
  createEmptyAdminBotMemberList,
  createEmptyAdminBotStandingMeetings,
  createEmptyAdminBotReimbursementState,
  createEmptyLabPapersState,
  createEmptyVenuePapersState,
  createEmptyWorkshopNudgeReviewState,
  EMPTY_SLACK_CHANNEL_CHECK,
  type AdminBotDashboardData,
  type AdminBotCvDigestJobState,
  type AdminBotLabPapersState,
  type AdminBotMemberListState,
  type AdminBotMemberNudgeState,
  type AdminBotReimbursementState,
  type AdminBotVenuePapersState,
  type SlackChannelCheck,
  type WorkshopNudgeReviewState,
} from "../controllers/admin.ts";
import { clearEvents, type EventsState } from "../controllers/events.ts";
import { clearLabTravel, type LabTravelState } from "../controllers/lab-travel.ts";
import { createEmptyAdminBotMemberRequests } from "../controllers/member-requests.ts";
import { createEmptyAdminBotMemberNudgeState } from "../controllers/nudges.ts";
import { stopAdminBotPreciseLocationRefresh } from "../controllers/precise-location.ts";
import { EMPTY_PROFILE_OVERVIEW_PAGE } from "../controllers/profile-overview.ts";
import { createRecLetterEligibilityState } from "../controllers/rec-letter-eligibility.ts";
import { invalidateMemberMap } from "../data/member-map.ts";
import { localTimezone } from "../data/timezones.ts";
import { EMPTY_PAGED_LIST } from "../load-more.ts";
import { EMPTY_TRIP_DRAFT } from "../views/time-availability.trip-editor.ts";
import type { MilestoneDraft, TimeAvailabilityDraft } from "../views/time-availability.ts";
import { type CheckinReturn, returnToCheckin } from "./checkin-return.ts";
import { currentWarmEpoch, forgetSessionReads } from "./read-cache.ts";
// Control UI module orchestrates member auth against the app view state.
//
// Bridges the pure AdminBot API client (`adminbot-auth.ts`) into the running
// app: validates the form, injects the returned gateway url/token via
// applySettings, and drives connect()/disconnect. The gateway token only ever
// flows through applySettings so it stays in sessionStorage-scoped plumbing.
import {
  type AuthErrorKind,
  type MemberImpersonator,
  type MemberOnboarding,
  type RosterMember,
  clearStoredMemberSession,
  fetchMemberSession,
  cacheOfflineMemberSession,
  fetchRoster,
  hasAcknowledgedOnboardingChecklist,
  loadStoredMemberSession,
  logoutMember,
  prefetchAuthedRead,
  renewPrefetchesSince,
  markOnboardingChecklistAcknowledged,
  resolveAdminBotBaseUrl,
  saveStoredMemberSession,
  stopImpersonation,
} from "./session.ts";

const MIN_CLAIM_PASSWORD_LENGTH = 10;

// "reset-request" asks for the email to mail a link to; "reset-confirm" is what the emailed link
// lands on, where the member types the new password.
export type LoginMode = "signin" | "claim" | "signup" | "reset-request" | "reset-confirm";

// Closed roster-load failure surface for the claim picker. `unreachable` is the
// AdminBot origin being down; `failed` is any other non-ok response.
export type RosterError = "unreachable" | "failed" | null;

// View-level failure surface; `claim-failed` folds server 400/403 during
// claim/signup, `pending-approval` is login hitting an unapproved account.
export type MemberAuthFailure = {
  kind:
    | "member-auth-failed"
    | "member-claim-failed"
    | "member-rate-limited"
    | "member-pending-approval"
    | "adminbot-unreachable";
  retryAfterSeconds?: number;
};

export type MemberAuthHost = {
  settings: UiSettings;
  password?: string;
  client?: { stop: () => void } | null;
  connected?: boolean;
  hello?: unknown;
  memberEmail: string;
  memberPassword: string;
  memberPasswordConfirm: string;
  loginMode: LoginMode;
  memberAuthBusy: boolean;
  tourLoginMember?: string | null;
  memberAuthFailure: MemberAuthFailure | null;
  memberFormError: string | null;
  loginPendingNotice: boolean;
  // Set from the ?passwordReset= link; the raw token is never persisted, so a reload of the
  // dashboard without the query parameter drops back to the normal gate.
  passwordResetToken: string;
  // The meeting whose check-in page sent the visitor here to sign in.
  checkinReturn?: CheckinReturn | null;
  // Shown after a reset request so the member sees an acknowledgement without it implying the
  // address exists (the service answers the same either way).
  passwordResetSent: boolean;
  passwordResetDone: boolean;
  rosterMembers: RosterMember[];
  rosterLoading: boolean;
  rosterError: RosterError;
  rosterFilter: string;
  selectedMemberId: string | null;
  memberName: string;
  memberSlackUserId: string;
  memberRole: string;
  memberAffiliation: string;
  memberResearchBranch: string;
  memberResearchTopics: string;
  memberProjects: string;
  memberHoursPerWeek: string;
  memberLocation: string;
  memberTimezone: string;
  memberPersonalWebsite: string;
  memberNotes: string;
  memberPrivilegeLevel: string | null;
  /** The PaperMentor tab is set up for one member, and this is not them. */
  paperMentorHidden?: boolean;
  memberId: string | null;
  // The signed-in member's name from the session, for pages that show who is signed in before the
  // roster loads (the /device page).
  memberDisplayName?: string | null;
  // The admin behind the session, while one of them is viewing the lab as somebody else. Null in
  // the ordinary case. Driven off what GET /auth/session reports rather than off what this client
  // last did, so a reload -- or a session that expired on its own -- lands in the right state.
  memberImpersonatedBy?: MemberImpersonator | null;
  // Set while the swap in either direction is in flight, so the banner and the members tab can
  // disable their buttons rather than let a double click open two sessions.
  memberImpersonationBusy?: boolean;
  memberImpersonationError?: string | null;
  // Cleared on session change. The self record and paper list load off the session; the full
  // roster loads on pages that need it. Both paths latch their reads, so an old member's data
  // must be removed before the next session renders.
  adminBotData?: AdminBotDashboardData;
  adminBotRosterLoadedAt?: number | null;
  adminBotRosterLoading?: boolean;
  adminBotRosterError?: string | null;
  adminBotRosterRequestId?: number;
  adminBotMemberMap?: import("../data/member-map.ts").MemberMap | null;
  adminBotMemberMapLoading?: boolean;
  adminBotMemberMapRequestId?: number;
  adminBotLoading?: boolean;
  adminBotError?: string | null;
  adminBotMemberList?: AdminBotMemberListState;
  adminBotStandingMeetings?: import("../controllers/admin.ts").AdminBotStandingMeetingsState;
  adminBotMemberRequests?: import("../controllers/member-requests.ts").AdminBotMemberRequestsState;
  adminBotMemberNudge?: AdminBotMemberNudgeState;
  resetMemberViewSessionState?: () => void;
  adminBotBusyActionId?: string | null;
  adminBotSelectedActionIds?: string[];
  adminBotBulkActionBusy?: boolean;
  adminBotTimeAvailabilityMemberId?: string;
  adminBotTimeAvailabilityRange?: import("../views/time-availability.ts").TimeAvailabilityRange;
  adminBotTimeChartWindow?: import("../views/time-allocation-chart.ts").TimeChartWindow | null;
  adminBotTimeAwayDraft?: TimeAvailabilityDraft;
  adminBotTimeAvailabilityDraft?: TimeAvailabilityDraft;
  adminBotMilestoneDraft?: MilestoneDraft;
  adminBotTripDraft?: import("../views/time-availability.trip-editor.ts").TripDraft;
  adminBotAvailabilityNotesDraft?: string | null;
  adminBotActiveCommitmentType?: string | null;
  adminBotTimeAvailabilitySaving?: boolean;
  myWorkCoauthorDraft?: Record<string, { email: string; name: string; twitter: string }>;
  myWorkBlockerDraft?: import("../projects/workspace.ts").BlockerDraft | null;
  myWorkProjectDraft?: string | null;
  myWorkProjectAlias?: string;
  myWorkProjectError?: string | null;
  myWorkProjectEdits?: Record<string, import("../projects/workspace.ts").ProjectDetailsDraft>;
  myWorkProjectVenues?: import("../projects/workspace.ts").ProjectVenueDraft[];
  myProjects?: import("../projects/model.ts").ProjectSummary[] | null;
  myProjectsError?: string | null;
  myProjectsChoosing?: boolean;
  myWorkChannelCheck?: SlackChannelCheck;
  profileEditingSection?: "basics" | null;
  profileAccountChecks?: Record<
    string,
    import("../views/profile-account-check.ts").ProfileAccountCheck
  >;
  adminBotVenueFilter?: string;
  adminBotPreregMissingEdit?: boolean;
  adminBotPaperCardId?: string | null;
  profileBadgeNomineeId?: string;
  adminBotBadgeAssignRowId?: string;
  adminBotBadgeMemberQuery?: string;
  adminBotBadgeEditId?: string;
  adminBotBadgeBusyKey?: string | null;
  adminBotBadgeNotice?: { kind: "success" | "error"; text: string } | null;
  profileBadgeBusy?: boolean;
  profileBadgeNotice?: { kind: "success" | "error"; text: string } | null;
  badgeSuggestionBusy?: boolean;
  badgeSuggestionNotice?: { kind: "success" | "error"; text: string } | null;
  profileBadgeSuggestOpen?: boolean;
  adminBotCvDigestJob?: AdminBotCvDigestJobState;
  adminBotVenueIndexJob?: AdminBotCvDigestJobState;
  adminBotChannelNamingJob?: AdminBotCvDigestJobState;
  adminBotVenuePapers?: AdminBotVenuePapersState;
  adminBotLabPapers?: AdminBotLabPapersState;
  adminBotWorkshopNudges?: WorkshopNudgeReviewState;
  registrations?: import("./session.ts").MemberRegistration[];
  registrationsLoading?: boolean;
  registrationsError?: import("../data/registrations.ts").RegistrationsLoadError | null;
  registrationsBusyId?: string | null;
  registrationsNotice?: { kind: "success" | "error"; text: string } | null;
  adminBotNotifications?: import("../api/workspace.ts").MemberNotification[];
  adminBotNotificationsError?: string | null;
  adminBotBroadcast?: import("../api/lab-sharing.ts").LabBroadcast | null;
  adminBotBroadcastHistory?: import("../api/lab-sharing.ts").LabBroadcast[];
  adminBotBroadcastDraft?: string;
  adminBotBroadcastExpiry?: string;
  adminBotBroadcastAvailability?: string;
  adminBotBroadcastTimezone?: string;
  adminBotBroadcastBusy?: boolean;
  adminBotBroadcastNotice?: { kind: "success" | "error"; text: string } | null;
  adminBotNotice?: { kind: "success" | "error"; text: string } | null;
  professorExpandedLists?: Set<string>;
  professorSearch?: Record<string, string>;
  memberSheet?: import("../api/onboarding.ts").MemberSheetView | null;
  memberSheetLoadedAt?: number | null;
  memberSheetBusy?: boolean;
  memberSheetError?: string | null;
  memberSheetEdits?: Record<string, string>;
  memberSheetBaseline?: Record<string, string>;
  memberSheetSelection?: number[];
  memberSheetSaveResult?: import("../api/onboarding.ts").MemberSheetEditResult | null;
  memberSheetOnboardResult?: import("../api/onboarding.ts").MemberSheetOnboardResult | null;
  memberSheetAddRowResult?: import("../api/onboarding.ts").MemberSheetAddRowResult | null;
  adminBotProfileOverview?: import("../api/members.ts").MemberProfileOverviewRow[];
  adminBotProfileOverviewPage?: import("../controllers/profile-overview.ts").ProfileOverviewPageState;
  adminBotProfileOverviewLoadedAt?: number | null;
  adminBotProfileOverviewLoading?: boolean;
  adminBotProfileOverviewError?: string | null;
  adminBotProfileOverviewFieldCount?: number;
  adminBotProfileOverviewReminding?: boolean;
  adminBotProfileOverviewNotice?: string | null;
  adminBotProfileAdoption?: import("../api/members.ts").MemberAdoptionSummary | null;
  adminBotEscalatedNudges?: import("../api/nudges.ts").EscalatedNudgeRow[];
  adminBotPiReview?: import("../api/paper-admin.ts").PiReviewRow[];
  adminBotPiReviewHistory?: import("../api/paper-admin.ts").PiReviewRow[];
  adminBotPiReviewError?: string | null;
  adminBotLocationDrift?: import("../api/profile.ts").LocationDrift | null;
  adminBotLocationDrifts?: import("../api/profile.ts").LocationDrift[];
  adminBotPreciseLocation?: import("../controllers/precise-location.ts").PreciseLocationState;
  adminBotLocationSaving?: boolean;
  adminBotLocationError?: string | null;
  adminBotMeetingSeries?: import("../api/meetings.ts").MeetingSeries[];
  adminBotMeetingSeriesPages?: import("../api/meetings.ts").MeetingSeriesPages;
  adminBotMeetingsRequestVersion?: number;
  adminBotMeetingsLoading?: boolean;
  adminBotMeetingsSaving?: boolean;
  adminBotMeetingsError?: string | null;
  adminBotMeetingNudgePreview?: import("../api/meetings.ts").MeetingAttendanceNudgePreview | null;
  adminBotMeetingNudgeResult?: import("../api/meetings.ts").MeetingAttendanceNudgeResult | null;
  adminBotMeetingNudgeBusy?: boolean;
  adminBotMeetingNudgeError?: string | null;
  adminBotMeetingRosters?: import("../api/meetings.ts").MeetingRosters;
  adminBotMeetingCheckins?: import("../api/meetings.ts").MeetingCheckinEntries;
  adminBotMeetingCheckinBoard?: import("../api/meetings.ts").MeetingCheckinBoard;
  adminBotMemberDetails?: import("../controllers/member-detail.ts").AdminBotMemberDetails;
  adminBotDuplicatePairs?: import("../controllers/member-detail.ts").AdminBotDuplicatePairs;
  calendarEvents?: import("../api/calendar.ts").CalendarEvent[];
  calendarEventsLoading?: boolean;
  calendarEventsError?: string | null;
  calendarSource?: import("../api/calendar.ts").LabCalendar | null;
  calendarMonth?: string;
  calendarPrompt?: string;
  calendarMessages?: Array<{ role: "user" | "assistant"; content: string }>;
  calendarDraft?: import("../api/calendar.ts").CalendarEventDraft | null;
  calendarDraftBusy?: boolean;
  calendarDraftError?: string | null;
  calendarSelectedEventId?: string | null;
  calendarOpenDay?: string | null;
  calendarOpenEventId?: string | null;
  calendarCancelConfirmation?: string | null;
  calendarCancelError?: string | null;
  calendarEditingEventId?: string | null;
  calendarAudience?: Record<string, unknown>;
  calendarExcludedMemberIds?: string[];
  calendarBusy?: boolean;
  calendarConfirming?: "save" | "invite" | null;
  adminBotPaperSlotOverview?: import("../api/paper-admin.ts").PaperSlotOverviewRow[];
  adminBotPaperSlots?: Record<string, import("../api/papers.ts").PaperCycle>;
  adminBotPaperSlotsOpen?: string[];
  adminBotPaperSlotsLoadedAt?: number | null;
  adminBotPaperSlotsLoading?: boolean;
  adminBotPaperSlotsError?: string | null;
  adminBotPaperSlotsNudging?: boolean;
  adminBotPaperSlotsNotice?: string | null;
  adminBotPaperSlotsBusyId?: string | null;
  adminBotPaperNudgeBatches?: import("../api/paper-admin.ts").PaperNudgeBatch[] | null;
  adminBotPaperNudgeLoading?: boolean;
  adminBotPaperNudgeSelected?: string[];
  adminBotTabUsage?: import("../api/workspace.ts").TabVisitReport | null;
  adminBotTabUsageLoadedAt?: number | null;
  adminBotTabUsageLoading?: boolean;
  adminBotTabUsageError?: string | null;
  adminBotTabUsageExporting?: boolean;
  adminBotReimbursement?: AdminBotReimbursementState;
  adminBotLogisticsRequests?: import("../api/logistics.ts").LogisticsRequest[];
  adminBotLogisticsRequestsLoading?: boolean;
  adminBotLogisticsRequestsError?: string | null;
  adminBotLogisticsRequestsLoadedAt?: number | null;
  adminBotLogisticsPage?: import("../load-more.ts").PagedListState;
  adminBotDeskLetters?: import("../controllers/logistics.ts").DeskLettersState;
  adminBotRecLetter?: import("../controllers/rec-letter-eligibility.ts").RecLetterEligibilityState;
  adminBotLogisticsOpenRequestId?: string | null;
  adminBotLogisticsOpenRequest?: import("../api/logistics.ts").LogisticsRequest | null;
  adminBotLogisticsOpenLoading?: boolean;
  adminBotLogisticsDraftScope?: string | null;
  adminBotLogisticsDescription?: string;
  adminBotLogisticsSignatureFiles?: File[];
  adminBotLogisticsAttachments?: File[];
  adminBotLogisticsSavedAt?: number | null;
  adminBotLettersSchools?: import("../data/logistics-draft.ts").RecommendationSchool[];
  adminBotLettersFacts?: import("../data/logistics-draft.ts").LetterFact[];
  adminBotLettersCvOverleafUrl?: string;
  adminBotLettersDriveFolderUrl?: string;
  adminBotLettersSavedAt?: number | null;
  adminBotMeetingRows?: import("../data/logistics-draft.ts").MeetingRequestRow[];
  adminBotMeetingSavedAt?: number | null;
  adminBotSignatureForm?: { driveUrl: string; deadline: string; context: string };
  adminBotLogisticsSignedNote?: string;
  adminBotLogisticsStatusNote?: string;
  adminBotLogisticsEditingId?: string | null;
  adminBotBadgeDefinitions?: import("../api/badges.ts").BadgeDefinition[];
  adminBotBadgeDefinitionsLoadedAt?: number | null;
  adminBotBadgeDefinitionsError?: import("../data/badges.ts").BadgeLoadError | null;
  adminBotBadgeNominations?: import("./session.ts").BadgeNominationView[];
  adminBotBadgeNominationsLoadedAt?: number | null;
  adminBotBadgeNominationsError?: import("../data/badges.ts").BadgeLoadError | null;
  profileBadgeNominations?: import("./session.ts").BadgeNominationView[];
  profileBadgeNominationsLoadedAt?: number | null;
  profileBadgeNominationsError?: import("../data/badges.ts").BadgeLoadError | null;
  adminBotBadgeSuggestions?: import("./session.ts").BadgeSuggestionView[];
  adminBotBadgeSuggestionsLoadedAt?: number | null;
  adminBotBadgeSuggestionsError?: import("../data/badges.ts").BadgeLoadError | null;
  adminBotOnboarding: MemberOnboarding | null;
  // Whether the signed-in member has explicitly clicked "I have read this" on the dashboard's
  // onboarding warning card, in this browser. False (and the card showing) is the default
  // whenever there is an onboarding checklist at all -- it is not tied to step completion.
  adminBotOnboardingAcknowledged: boolean;
  adminBotOnboardingBusyStepId: string | null;
  adminBotOnboardingError: string | null;
  // Collaborate's state, declared here only so signing out can drop it. All optional: the hosts
  // that drive this flow without rendering the tab (tests, the console) never set any of them.
  labSharing?: import("../data/lab-sharing.ts").LabSharingSnapshot | undefined;
  labSharingLoading?: boolean;
  labSharingErrors?: string[];
  labSharingMembers?: import("../data/lab-sharing.ts").LabSharingMemberMatch[];
  labSharingAnnouncements?: import("../views/lab-sharing.ts").Announcement[];
  labSharingNotice?: string | null;
  labSharingSearchQuery?: string;
  labSharingAskProjectId?: string;
  labSharingAskComment?: string;
  labSharingAskTags?: string[];
  labSharingInvitedMemberIds?: string[];
  labSharingRespondedInviteIds?: string[];
  // Optional so the auth flow can be driven by hosts that never render the gate (tests, the
  // console). Signing out closes it so the visitor lands on the public shell, not the form.
  authGateVisible?: boolean;
  // Latch owned by app-gateway: device-token recovery runs at most once per connected session.
  // Signing in is a new session, so the flow below clears it.
  deviceTokenRecoveryAttempted?: boolean;
  changePasswordCurrent: string;
  changePasswordNew: string;
  changePasswordConfirm: string;
  changePasswordBusy: boolean;
  changePasswordError: string | null;
  changePasswordNotice: string | null;
  applySettings: (next: UiSettings) => void;
  connect: () => void;
} & LabTravelState &
  EventsState;

function toMemberAuthFailure(
  kind: AuthErrorKind,
  retryAfterSeconds: number | undefined,
  mode: LoginMode,
): MemberAuthFailure {
  if (kind === "unreachable") {
    return { kind: "adminbot-unreachable" };
  }
  if (kind === "rate-limited") {
    return { kind: "member-rate-limited", retryAfterSeconds };
  }
  if (kind === "pending-approval") {
    return { kind: "member-pending-approval" };
  }
  // weak-password only reaches here for claim/signup; auth-failed there is still a
  // claim problem (e.g. already-claimed / disallowed email).
  if (kind === "weak-password" || mode !== "signin") {
    return { kind: "member-claim-failed" };
  }
  return { kind: "member-auth-failed" };
}

function splitCommaList(value: string): string[] {
  return value
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function parseOptionalNumber(value: string): number | undefined {
  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function buildSignupProfile(host: MemberAuthHost): SignupProfile {
  const topics = splitCommaList(host.memberResearchTopics);
  const projects = splitCommaList(host.memberProjects);
  const affiliation = host.memberAffiliation.trim();
  const slackUserId = host.memberSlackUserId.trim();
  const role = host.memberRole.trim();
  const researchBranch = host.memberResearchBranch.trim();
  const hoursPerWeek = parseOptionalNumber(host.memberHoursPerWeek);
  const location = host.memberLocation.trim();
  const timezone = host.memberTimezone.trim();
  const personalWebsite = host.memberPersonalWebsite.trim();
  const notes = host.memberNotes.trim();
  return {
    name: host.memberName.trim(),
    ...(slackUserId ? { slack_user_id: slackUserId } : {}),
    ...(role ? { role } : {}),
    ...(affiliation ? { affiliation } : {}),
    ...(researchBranch ? { research_branch: researchBranch } : {}),
    ...(topics.length ? { research_topics: topics } : {}),
    ...(projects.length ? { projects } : {}),
    ...(hoursPerWeek !== undefined ? { hours_per_week: hoursPerWeek } : {}),
    ...(location ? { location } : {}),
    ...(timezone ? { timezone } : {}),
    ...(personalWebsite ? { personal_website: personalWebsite } : {}),
    ...(notes ? { notes } : {}),
  };
}

// Loads the unclaimed roster for the claim picker. Called when the user enters
// claim mode; leaves an existing selection untouched on refresh.
export async function loadRoster(host: MemberAuthHost): Promise<void> {
  const query = host.rosterFilter.trim();
  host.rosterLoading = true;
  host.memberAuthFailure = null;
  try {
    const result = await fetchRoster(resolveAdminBotBaseUrl(host.settings), query);
    if (host.rosterFilter.trim() !== query) {
      return;
    }
    if (result.ok) {
      const selected = host.rosterMembers.find((member) => member.id === host.selectedMemberId);
      host.rosterMembers = selected
        ? [selected, ...result.value.filter((member) => member.id !== selected.id)]
        : result.value;
      host.rosterError = null;
      return;
    }
    // Distinguish a down origin from any other failure so the picker can offer a
    // retry instead of the misleading "no matching profiles" empty state.
    host.rosterError = result.kind === "unreachable" ? "unreachable" : "failed";
    if (result.kind === "unreachable") {
      host.memberAuthFailure = { kind: "adminbot-unreachable" };
    }
  } finally {
    if (host.rosterFilter.trim() === query) {
      host.rosterLoading = false;
    }
  }
}

// Gives this browser its own gateway credential: a device token minted from the member session and
// capped at their privilege. Returns true when the browser can connect on that token alone, which
// is the whole point — no member ever has to hold (or paste) the shared gateway secret.
//
// Returns false whenever the token can't be minted (insecure context with no crypto.subtle, an
// AdminBot that predates the route, or a gateway with no shared secret to bind to). The caller then
// fails closed rather than handing a browser the service-wide gateway credential.
async function ensureMemberDeviceToken(
  host: MemberAuthHost,
  sessionToken: string,
  isCurrent?: () => boolean,
): Promise<boolean> {
  if (isCurrent?.() === false || typeof crypto === "undefined" || !crypto.subtle) {
    return false;
  }
  try {
    const identity = await loadOrCreateDeviceIdentity();
    if (isCurrent?.() === false) {
      return false;
    }
    const result = await issueDeviceToken(
      {
        deviceId: identity.deviceId,
        publicKey: identity.publicKey,
        ...(typeof navigator === "undefined" ? {} : { platform: navigator.platform }),
      },
      sessionToken,
      resolveAdminBotBaseUrl(host.settings),
    );
    if (!result.ok) {
      return false;
    }
    if (isCurrent?.() === false || loadStoredMemberSession()?.sessionToken !== sessionToken) {
      return false;
    }
    // Stored under the same key the gateway client reads at connect, so the client picks it up
    // with no extra plumbing and re-uses it on every later reload.
    storeDeviceAuthToken({
      deviceId: identity.deviceId,
      role: "operator",
      token: result.value.token,
      scopes: result.value.scopes,
    });
    return true;
  } catch {
    return false;
  }
}

// Applies the gateway settings a signed-in member connects with. A member session is never allowed
// to carry the shared gateway secret: if device-token issuance is unavailable, fail closed instead
// of turning every browser session into a copy of the server credential.
async function connectAsMember(
  host: MemberAuthHost,
  session: { session_token?: string; gateway?: { url?: string } },
  sessionToken: string,
  isCurrent?: () => boolean,
) {
  const hasDeviceToken = await ensureMemberDeviceToken(host, sessionToken, isCurrent);
  if (isCurrent?.() === false || loadStoredMemberSession()?.sessionToken !== sessionToken) {
    return;
  }
  if (!hasDeviceToken) {
    host.memberFormError =
      "This browser could not obtain its device credential. Try signing in again or contact an administrator.";
    return;
  }
  host.applySettings({
    ...host.settings,
    gatewayUrl: resolveAdvertisedGatewayUrl({
      advertised: session.gateway?.url,
      current: host.settings.gatewayUrl,
      ...(typeof window === "undefined" ? {} : { pageHref: window.location?.href }),
    }),
    token: "",
  });
  host.connect();
}

function clearMemberScopedData(host: MemberAuthHost): void {
  host.tourLoginMember = null;
  // Kept read bodies and shared in-flight reads are the departing member's data too.
  forgetSessionReads();
  forgetPageScroll();
  forgetAdminQueues(host);
  host.adminBotRosterRequestId = (host.adminBotRosterRequestId ?? 0) + 1;
  host.adminBotRosterLoadedAt = null;
  host.adminBotRosterLoading = false;
  host.adminBotRosterError = null;
  invalidateMemberMap(host);
  if (host.adminBotData) {
    host.adminBotData = createEmptyAdminBotDashboardData();
  }
  host.adminBotLoading = false;
  host.adminBotError = null;
  if (host.adminBotMemberList) {
    host.adminBotMemberList = createEmptyAdminBotMemberList();
  }
  // Guest lists name people; the next session on this browser reads its own.
  if (host.adminBotStandingMeetings) {
    host.adminBotStandingMeetings = createEmptyAdminBotStandingMeetings();
  }
  // Requests name the people proposed and who proposed them; the next session reads its own.
  if (host.adminBotMemberRequests) {
    host.adminBotMemberRequests = createEmptyAdminBotMemberRequests();
  }
  host.adminBotMemberNudge = createEmptyAdminBotMemberNudgeState();
  host.resetMemberViewSessionState?.();
  host.adminBotBusyActionId = null;
  host.adminBotSelectedActionIds = [];
  host.adminBotBulkActionBusy = false;
  host.adminBotTimeAvailabilityMemberId = "";
  host.adminBotTimeAvailabilityRange = "month";
  host.adminBotTimeChartWindow = null;
  const emptyScheduleDraft: TimeAvailabilityDraft = {
    category: "jinesis",
    customLabel: "",
    project: "",
    start: "",
    end: "",
    hoursPerWeek: "",
    wholeDay: true,
    note: "",
    link: "",
    editingIndex: null,
  };
  host.adminBotTimeAwayDraft = { ...emptyScheduleDraft, category: "vacation" };
  host.adminBotTimeAvailabilityDraft = { ...emptyScheduleDraft };
  host.adminBotMilestoneDraft = {
    date: "",
    label: "",
    link: "",
    time: "",
    timezone: localTimezone(),
  };
  host.adminBotTripDraft = EMPTY_TRIP_DRAFT;
  host.adminBotAvailabilityNotesDraft = null;
  host.adminBotActiveCommitmentType = null;
  host.adminBotTimeAvailabilitySaving = false;
  host.myWorkCoauthorDraft = {};
  host.myWorkBlockerDraft = null;
  host.myWorkProjectDraft = null;
  host.myWorkProjectAlias = "";
  host.myWorkProjectError = null;
  host.myWorkProjectEdits = {};
  host.myWorkProjectVenues = [];
  // Another member's projects must not survive into this session's sidebar.
  host.myProjects = null;
  host.myProjectsError = null;
  host.myProjectsChoosing = false;
  host.myWorkChannelCheck = { ...EMPTY_SLACK_CHANNEL_CHECK };
  host.profileEditingSection = null;
  host.profileAccountChecks = {};
  host.adminBotVenueFilter = "";
  host.adminBotPreregMissingEdit = false;
  host.adminBotPaperCardId = null;
  host.profileBadgeNomineeId = "";
  host.adminBotBadgeAssignRowId = "";
  host.adminBotBadgeMemberQuery = "";
  host.adminBotBadgeEditId = "";
  host.adminBotBadgeBusyKey = null;
  host.adminBotBadgeNotice = null;
  host.profileBadgeBusy = false;
  host.profileBadgeNotice = null;
  host.badgeSuggestionBusy = false;
  host.badgeSuggestionNotice = null;
  host.profileBadgeSuggestOpen = false;
  host.adminBotCvDigestJob = { status: "idle" };
  host.adminBotVenueIndexJob = { status: "idle" };
  host.adminBotChannelNamingJob = { status: "idle" };
  host.adminBotVenuePapers = createEmptyVenuePapersState();
  host.adminBotLabPapers = createEmptyLabPapersState();
  host.adminBotWorkshopNudges = createEmptyWorkshopNudgeReviewState();
  host.registrations = [];
  host.registrationsLoading = false;
  host.registrationsError = null;
  host.registrationsBusyId = null;
  host.registrationsNotice = null;
  host.adminBotNotifications = undefined;
  host.adminBotNotificationsError = null;
  host.adminBotBroadcast = undefined;
  host.adminBotBroadcastHistory = undefined;
  host.adminBotBroadcastDraft = undefined;
  host.adminBotBroadcastExpiry = undefined;
  host.adminBotBroadcastAvailability = undefined;
  host.adminBotBroadcastTimezone = undefined;
  host.adminBotBroadcastBusy = false;
  host.adminBotBroadcastNotice = null;
  host.adminBotNotice = null;
  host.professorExpandedLists = new Set();
  host.professorSearch = {};
  host.memberSheet = null;
  host.memberSheetLoadedAt = null;
  host.memberSheetBusy = false;
  host.memberSheetError = null;
  host.memberSheetEdits = {};
  host.memberSheetBaseline = {};
  host.memberSheetSelection = [];
  host.memberSheetSaveResult = null;
  host.memberSheetOnboardResult = null;
  host.memberSheetAddRowResult = null;
  host.adminBotProfileOverview = [];
  host.adminBotProfileOverviewPage = EMPTY_PROFILE_OVERVIEW_PAGE;
  host.adminBotProfileOverviewLoadedAt = null;
  host.adminBotProfileOverviewLoading = false;
  host.adminBotProfileOverviewError = null;
  host.adminBotProfileOverviewFieldCount = 0;
  host.adminBotProfileOverviewReminding = false;
  host.adminBotProfileOverviewNotice = null;
  host.adminBotProfileAdoption = null;
  host.adminBotEscalatedNudges = [];
  host.adminBotPiReview = [];
  host.adminBotPiReviewHistory = [];
  host.adminBotPiReviewError = null;
  host.adminBotLocationDrift = undefined;
  host.adminBotLocationDrifts = undefined;
  host.adminBotPreciseLocation = undefined;
  stopAdminBotPreciseLocationRefresh();
  host.adminBotLocationSaving = false;
  host.adminBotLocationError = null;
  host.adminBotMeetingSeries = undefined;
  // Emptied, not left for the next index to replace: a series read in flight checks for its own
  // pending entry, so dropping it is what makes the previous member's late reply land nowhere.
  host.adminBotMeetingSeriesPages = {};
  host.adminBotMeetingsRequestVersion = (host.adminBotMeetingsRequestVersion ?? 0) + 1;
  host.adminBotMeetingsLoading = false;
  host.adminBotMeetingsSaving = false;
  host.adminBotMeetingsError = null;
  host.adminBotMeetingNudgePreview = null;
  host.adminBotMeetingNudgeResult = null;
  host.adminBotMeetingNudgeBusy = false;
  host.adminBotMeetingNudgeError = null;
  host.adminBotMeetingRosters = {};
  host.adminBotMeetingCheckins = {};
  host.adminBotMeetingCheckinBoard = undefined;
  host.adminBotMemberDetails = {};
  host.adminBotDuplicatePairs = undefined;
  host.calendarEvents = undefined;
  host.calendarEventsLoading = false;
  host.calendarEventsError = null;
  host.calendarSource = null;
  host.calendarMonth = undefined;
  host.calendarPrompt = "";
  host.calendarMessages = [];
  host.calendarDraft = null;
  host.calendarDraftBusy = false;
  host.calendarDraftError = null;
  host.calendarSelectedEventId = null;
  host.calendarOpenDay = null;
  host.calendarOpenEventId = null;
  host.calendarCancelConfirmation = null;
  host.calendarCancelError = null;
  host.calendarEditingEventId = null;
  host.calendarAudience = {};
  host.calendarExcludedMemberIds = [];
  host.calendarBusy = false;
  host.calendarConfirming = null;
  host.adminBotPaperSlotOverview = [];
  host.adminBotPaperSlots = {};
  host.adminBotPaperSlotsOpen = [];
  host.adminBotPaperSlotsLoadedAt = null;
  host.adminBotPaperSlotsLoading = false;
  host.adminBotPaperSlotsError = null;
  host.adminBotPaperSlotsNudging = false;
  host.adminBotPaperSlotsNotice = null;
  host.adminBotPaperSlotsBusyId = null;
  host.adminBotPaperNudgeBatches = null;
  host.adminBotPaperNudgeLoading = false;
  host.adminBotPaperNudgeSelected = [];
  host.adminBotTabUsage = null;
  host.adminBotTabUsageLoadedAt = null;
  host.adminBotTabUsageLoading = false;
  host.adminBotTabUsageError = null;
  host.adminBotTabUsageExporting = false;
  if (host.adminBotReimbursement) {
    host.adminBotReimbursement = createEmptyAdminBotReimbursementState();
  }
  if (host.adminBotLogisticsRequests) {
    host.adminBotLogisticsRequests = [];
  }
  host.adminBotLogisticsRequestsLoading = false;
  host.adminBotLogisticsRequestsError = null;
  host.adminBotLogisticsRequestsLoadedAt = null;
  host.adminBotLogisticsPage = EMPTY_PAGED_LIST;
  host.adminBotDeskLetters = { requests: [], loading: false, loadedAt: null };
  // Another member's eligibility, or an admin's freeze notes, must not outlive the session.
  if (host.adminBotRecLetter) {
    host.adminBotRecLetter = createRecLetterEligibilityState();
  }
  host.adminBotLogisticsOpenRequestId = null;
  host.adminBotLogisticsOpenRequest = null;
  host.adminBotLogisticsOpenLoading = false;
  host.adminBotLogisticsDraftScope = null;
  host.adminBotLogisticsDescription = "";
  host.adminBotLogisticsSignatureFiles = [];
  host.adminBotLogisticsAttachments = [];
  host.adminBotLogisticsSavedAt = null;
  host.adminBotLettersSchools = [];
  host.adminBotLettersFacts = [];
  host.adminBotLettersCvOverleafUrl = "";
  host.adminBotLettersDriveFolderUrl = "";
  host.adminBotLettersSavedAt = null;
  host.adminBotMeetingRows = [];
  host.adminBotMeetingSavedAt = null;
  host.adminBotSignatureForm = { driveUrl: "", deadline: "", context: "" };
  host.adminBotLogisticsSignedNote = "";
  host.adminBotLogisticsStatusNote = "";
  host.adminBotLogisticsEditingId = null;
  host.adminBotBadgeDefinitions = [];
  host.adminBotBadgeDefinitionsLoadedAt = null;
  host.adminBotBadgeDefinitionsError = null;
  host.adminBotBadgeNominations = [];
  host.adminBotBadgeNominationsLoadedAt = null;
  host.adminBotBadgeNominationsError = null;
  host.profileBadgeNominations = [];
  host.profileBadgeNominationsLoadedAt = null;
  host.profileBadgeNominationsError = null;
  host.adminBotBadgeSuggestions = [];
  host.adminBotBadgeSuggestionsLoadedAt = null;
  host.adminBotBadgeSuggestionsError = null;
  host.labSharing = undefined;
  host.labSharingLoading = false;
  host.labSharingErrors = [];
  host.labSharingMembers = [];
  host.labSharingAnnouncements = [];
  host.labSharingNotice = null;
  host.labSharingSearchQuery = "";
  host.labSharingAskProjectId = "";
  host.labSharingAskComment = "";
  host.labSharingAskTags = [];
  host.labSharingInvitedMemberIds = [];
  host.labSharingRespondedInviteIds = [];
  // Stops this browser's location watch too: the next person to sign in here must not inherit it,
  // and the opt-in they hold is read fresh for their own session.
  clearLabTravel(host);
  clearEvents(host);
}

async function applyMemberSession(host: MemberAuthHost, session: MemberSession) {
  clearMemberScopedData(host);
  await cacheOfflineMemberSession(
    session.session_token,
    resolveAdminBotBaseUrl(host.settings),
    session,
  );
  saveStoredMemberSession({
    sessionToken: session.session_token,
    expiresAt: session.expires_at,
  });
  // Again, now that the token has changed. The write above waited, and a render in that gap starts
  // reads on the departing session: one that landed left that member's row behind, and one still
  // in flight will find the token changed and leave its loading flag set, which nothing else
  // clears -- the new member's dashboard then never loads ("Loading lab members…" for good).
  clearMemberScopedData(host);
  host.memberPassword = "";
  host.memberPasswordConfirm = "";
  host.memberFormError = null;
  host.memberAuthFailure = null;
  // Persist real privilege so the Gateway-RPC admin surfaces gate on it instead
  // of assuming admin for every signed-in member.
  host.memberPrivilegeLevel = session.member?.privilege_level ?? null;
  host.paperMentorHidden = session.papermentor_hidden === true;
  host.memberId = session.member?.id ?? null;
  host.memberDisplayName = session.member?.name ?? null;
  host.memberImpersonatedBy = session.impersonated_by ?? null;
  // A rejected device token before sign-in cannot recover — recoverFromRejectedDeviceToken needs a
  // member session and returns false without one — but it still burns the once-per-session latch.
  // Signing in is exactly the event that makes recovery possible, so re-arm it here; otherwise the
  // first login after a stale token shows "device token mismatch" and only a page reload fixes it.
  host.deviceTokenRecoveryAttempted = false;
  host.adminBotOnboarding = session.member?.onboarding ?? null;
  // The dashboard warning card is driven straight off this on every login -- not a one-time
  // "auto-show" like the old popup, since the whole point is that it keeps warning until
  // explicitly acknowledged, reload after reload.
  host.adminBotOnboardingAcknowledged = host.memberId
    ? hasAcknowledgedOnboardingChecklist(host.memberId)
    : true;
  // They came to sign in to a meeting, not to use the dashboard.
  if (await returnToCheckin(host)) {
    return;
  }
  clearSignedOutView(host);
  await connectAsMember(host, session, session.session_token);
  if (host.memberId === session.member?.id && !session.impersonated_by) {
    host.tourLoginMember = host.memberId;
  }
}

/**
 * Asks the service to mail a reset link. Succeeds for any well-formed address — the service will
 * not say whether an account exists — so the acknowledgement is phrased as "if that address has an
 * account" rather than as confirmation.
 */
async function submitPasswordResetRequest(host: MemberAuthHost, email: string): Promise<void> {
  if (!email) {
    host.memberFormError = t("login.member.errorEmailRequired");
    return;
  }
  host.memberAuthBusy = true;
  try {
    const result = await requestPasswordReset(email, resolveAdminBotBaseUrl(host.settings));
    if (!result.ok) {
      host.memberAuthFailure = toMemberAuthFailure(result.kind, result.retryAfterSeconds, "signin");
      return;
    }
    host.passwordResetSent = true;
  } finally {
    host.memberAuthBusy = false;
  }
}

/** Redeems the token from the emailed link. On success the member is sent back to a clean sign-in. */
async function submitPasswordResetConfirm(host: MemberAuthHost, password: string): Promise<void> {
  if (!password) {
    host.memberFormError = t("login.member.errorRequired");
    return;
  }
  if (password.length < MIN_CLAIM_PASSWORD_LENGTH) {
    host.memberFormError = t("login.member.errorTooShort", {
      min: String(MIN_CLAIM_PASSWORD_LENGTH),
    });
    return;
  }
  if (password !== host.memberPasswordConfirm) {
    host.memberFormError = t("login.member.errorMismatch");
    return;
  }
  host.memberAuthBusy = true;
  try {
    const result = await confirmPasswordReset(
      host.passwordResetToken,
      password,
      resolveAdminBotBaseUrl(host.settings),
    );
    if (!result.ok) {
      // An expired or already-used link is the common case here and is not a credential failure,
      // so it reads as a form error with a way forward rather than a sign-in failure panel.
      host.memberFormError =
        result.kind === "unreachable"
          ? t("login.member.reset.errorUnreachable")
          : t("login.member.reset.errorInvalidLink");
      return;
    }
    host.memberPassword = "";
    host.memberPasswordConfirm = "";
    host.passwordResetToken = "";
    host.passwordResetDone = true;
    host.loginMode = "signin";
  } finally {
    host.memberAuthBusy = false;
  }
}

export async function submitMemberAuth(host: MemberAuthHost): Promise<void> {
  host.memberFormError = null;
  host.memberAuthFailure = null;
  const mode = host.loginMode;
  const email = host.memberEmail.trim();
  const password = host.memberPassword;
  // The two reset modes each use only half of this form (an email, or a new password), so they are
  // handled before the shared "both fields required" guard below.
  if (mode === "reset-request") {
    await submitPasswordResetRequest(host, email);
    return;
  }
  if (mode === "reset-confirm") {
    await submitPasswordResetConfirm(host, password);
    return;
  }
  if (!email || !password) {
    host.memberFormError = t("login.member.errorRequired");
    return;
  }
  if (mode !== "signin") {
    if (mode === "claim" && !host.selectedMemberId) {
      host.memberFormError = t("login.member.errorNoSelection");
      return;
    }
    if (mode === "signup" && !host.memberName.trim()) {
      host.memberFormError = t("login.member.errorNameRequired");
      return;
    }
    if (password.length < MIN_CLAIM_PASSWORD_LENGTH) {
      host.memberFormError = t("login.member.errorTooShort", {
        min: String(MIN_CLAIM_PASSWORD_LENGTH),
      });
      return;
    }
    if (password !== host.memberPasswordConfirm) {
      host.memberFormError = t("login.member.errorMismatch");
      return;
    }
  }

  const baseUrl = resolveAdminBotBaseUrl(host.settings);
  host.memberAuthBusy = true;
  try {
    if (mode === "signin") {
      const result = await loginMember(email, password, baseUrl);
      if (!result.ok) {
        host.memberAuthFailure = toMemberAuthFailure(result.kind, result.retryAfterSeconds, mode);
        return;
      }
      await applyMemberSession(host, result.value);
      return;
    }
    // Claim/signup do not log in — the account awaits admin approval.
    const result =
      mode === "claim"
        ? await claimMember(host.selectedMemberId ?? "", email, password, baseUrl)
        : await signupMember(buildSignupProfile(host), email, password, baseUrl);
    if (!result.ok) {
      host.memberAuthFailure = toMemberAuthFailure(result.kind, result.retryAfterSeconds, mode);
      return;
    }
    host.memberPassword = "";
    host.memberPasswordConfirm = "";
    host.loginPendingNotice = true;
  } finally {
    host.memberAuthBusy = false;
  }
}

// Resume outcome kinds let the init path decide whether to fall back to the gate.
export type ResumeOutcome = "no-session" | "resumed" | "unreachable" | "cleared";

export async function resumeMemberSession(
  host: MemberAuthHost,
  isCurrent?: () => boolean,
): Promise<ResumeOutcome> {
  const stored = loadStoredMemberSession();
  if (!stored) {
    return "no-session";
  }
  const baseUrl = resolveAdminBotBaseUrl(host.settings);
  // Every signed-in page starts from the member's own profile. Ask for it beside the session
  // check instead of after it; if the session turns out to be dead the answer is never kept.
  const sentAt = currentWarmEpoch();
  prefetchAuthedRead(baseUrl, "/lab/members/self", stored.sessionToken);
  const result = await fetchMemberSession(stored.sessionToken, baseUrl);
  if (isCurrent?.() === false || loadStoredMemberSession()?.sessionToken !== stored.sessionToken) {
    return "no-session";
  }
  if (result.ok) {
    if (
      host.memberId !== result.value.member?.id ||
      host.memberPrivilegeLevel !== (result.value.member?.privilege_level ?? null)
    ) {
      clearMemberScopedData(host);
      // That reset also dropped the reads sent beside this check with the same token: the
      // profile above and the reads the URL's page started at boot. They are this session's.
      renewPrefetchesSince(stored.sessionToken, sentAt);
    }
    saveStoredMemberSession({
      sessionToken: stored.sessionToken,
      expiresAt: result.value.expires_at,
      // The admin's own session, parked while they view as this member. Dropping it here meant a
      // reload mid-view left no way back but signing in again, and let the viewed member's reads
      // be kept on the admin's device as if they were the admin's own.
      ...(stored.impersonator ? { impersonator: stored.impersonator } : {}),
    });
    host.memberPrivilegeLevel = result.value.member?.privilege_level ?? null;
    host.paperMentorHidden = result.value.papermentor_hidden === true;
    host.memberId = result.value.member?.id ?? null;
    host.memberDisplayName = result.value.member?.name ?? null;
    host.memberImpersonatedBy = result.value.impersonated_by ?? null;
    // Refreshed on every resume, not just a fresh sign-in: the dashboard warning card is meant
    // to keep appearing on reload after reload until the member actually acknowledges it.
    host.adminBotOnboarding = result.value.member?.onboarding ?? null;
    host.adminBotOnboardingAcknowledged = host.memberId
      ? hasAcknowledgedOnboardingChecklist(host.memberId)
      : true;
    clearSignedOutView(host);
    if (!result.cached) {
      await connectAsMember(host, result.value, stored.sessionToken, isCurrent);
    }
    return "resumed";
  }
  if (result.kind === "unreachable") {
    // AdminBot down: keep the (still-valid) session and surface the hint so the
    // user retries rather than losing their login.
    host.memberAuthFailure = { kind: "adminbot-unreachable" };
    return "unreachable";
  }
  // 401 / rejected: the stored session is dead. Remove its data and gateway access before
  // returning to the gate; clearing only the browser token leaves an authenticated view alive.
  clearLocalMemberSession(host);
  await clearMemberDeviceToken(() => loadStoredMemberSession() === null);
  return "cleared";
}

/**
 * Start viewing the lab as another member.
 *
 * The admin's own session is parked in storage rather than dropped, and the impersonated one takes
 * its place as the active token -- so every existing call site keeps reading "the session" without
 * knowing anything has happened, which is what makes the whole app render the member's view rather
 * than only the pages that were taught about impersonation.
 *
 * Everything else about this is `applyMemberSession`, the same path a fresh sign-in takes: the
 * gateway reconnects with the member's privileges, the dashboard reloads against their data, and
 * the onboarding card resolves for them. Reusing it is the point -- a bespoke half-swap is how a
 * page ends up showing one member's roster and another's papers.
 */
export async function beginViewAs(host: MemberAuthHost, memberId: string): Promise<void> {
  const stored = loadStoredMemberSession();
  if (!stored || host.memberImpersonationBusy) {
    return;
  }
  // Refuse to nest locally as well as server-side, so the button cannot get an admin into a state
  // whose way back is ambiguous even briefly.
  if (stored.impersonator) {
    return;
  }
  const baseUrl = resolveAdminBotBaseUrl(host.settings);
  host.memberImpersonationBusy = true;
  host.memberImpersonationError = null;
  try {
    const result = await startImpersonation(memberId, stored.sessionToken, baseUrl);
    if (loadStoredMemberSession()?.sessionToken !== stored.sessionToken) {
      if (result.ok) {
        await logoutMember(result.value.session_token, baseUrl);
      }
      return;
    }
    if (!result.ok) {
      host.memberImpersonationError =
        result.kind === "unreachable" ? t("impersonation.unreachable") : t("impersonation.refused");
      return;
    }
    await applyMemberSession(host, result.value);
    if (loadStoredMemberSession()?.sessionToken !== result.value.session_token) {
      // Sign-out may have happened while the new device credential was being minted.
      await Promise.all([
        logoutMember(result.value.session_token, baseUrl),
        logoutMember(stored.sessionToken, baseUrl),
      ]);
      return;
    }
    // After applyMemberSession, which has just written the new token: parking the admin's own has
    // to be the last write, or the save inside it would drop it again.
    saveStoredMemberSession({
      sessionToken: result.value.session_token,
      expiresAt: result.value.expires_at,
      impersonator: { sessionToken: stored.sessionToken, expiresAt: stored.expiresAt },
    });
  } finally {
    host.memberImpersonationBusy = false;
  }
}

/**
 * Stop viewing as another member and go back to the admin's own account.
 *
 * The parked token is picked up and re-resumed through the normal path, so the admin lands exactly
 * where a reload would have put them. If there is nothing parked -- a session restored from an
 * older client, say -- signing out is the honest fallback: staying in a member's view with no way
 * back would be worse than asking for a password.
 */
export async function endViewAs(host: MemberAuthHost): Promise<void> {
  const stored = loadStoredMemberSession();
  if (!stored || host.memberImpersonationBusy) {
    return;
  }
  const baseUrl = resolveAdminBotBaseUrl(host.settings);
  host.memberImpersonationBusy = true;
  host.memberImpersonationError = null;
  try {
    // Told to the service first, so the audit trail closes the view even if the local restore then
    // fails. Best-effort by contract -- see stopImpersonation.
    await stopImpersonation(stored.sessionToken, baseUrl);
    if (loadStoredMemberSession()?.sessionToken !== stored.sessionToken) {
      return;
    }
    if (!stored.impersonator) {
      host.memberImpersonatedBy = null;
      await signOutMember(host);
      return;
    }
    saveStoredMemberSession({
      sessionToken: stored.impersonator.sessionToken,
      expiresAt: stored.impersonator.expiresAt,
    });
    if ((await resumeMemberSession(host)) !== "resumed") {
      // The admin's own session died while they were away (expired, or revoked elsewhere). There
      // is nothing left to go back to, so land on the gate rather than on a half-restored view.
      host.memberImpersonatedBy = null;
      await signOutMember(host);
    }
  } finally {
    host.memberImpersonationBusy = false;
  }
}

export function hasStoredMemberSession(): boolean {
  return loadStoredMemberSession() !== null;
}

// Populate the signed-in member's privilege level from the stored session so the
// privilege-gated admin surfaces (Lab Members) resolve their mode on reload even
// when the gateway token is already present (sessionStorage-scoped) and the full
// resume is skipped. Best-effort: a failed/unreachable fetch leaves the safe
// default (null → read-only "general" mode) in place.
export async function loadMemberPrivilege(host: MemberAuthHost): Promise<void> {
  const stored = loadStoredMemberSession();
  if (!stored) {
    host.memberPrivilegeLevel = null;
    host.memberId = null;
    host.memberDisplayName = null;
    return;
  }
  const baseUrl = resolveAdminBotBaseUrl(host.settings);
  // As on resume: the profile every signed-in page starts from goes out beside the check.
  prefetchAuthedRead(baseUrl, "/lab/members/self", stored.sessionToken);
  const result = await fetchMemberSession(stored.sessionToken, baseUrl);
  if (loadStoredMemberSession()?.sessionToken !== stored.sessionToken) {
    return;
  }
  if (result.ok) {
    host.memberPrivilegeLevel = result.value.member?.privilege_level ?? null;
    host.paperMentorHidden = result.value.papermentor_hidden === true;
    host.memberId = result.value.member?.id ?? null;
    host.memberDisplayName = result.value.member?.name ?? null;
    host.memberImpersonatedBy = result.value.impersonated_by ?? null;
    host.adminBotOnboarding = result.value.member?.onboarding ?? null;
    host.adminBotOnboardingAcknowledged = host.memberId
      ? hasAcknowledgedOnboardingChecklist(host.memberId)
      : true;
  }
}

function clearLocalMemberSession(host: MemberAuthHost): void {
  clearStoredMemberSession();
  clearMemberScopedData(host);
  host.memberAuthFailure = null;
  host.memberFormError = null;
  host.loginPendingNotice = false;
  host.memberEmail = "";
  host.memberPassword = "";
  host.memberPasswordConfirm = "";
  host.selectedMemberId = null;
  host.rosterFilter = "";
  host.memberName = "";
  host.memberSlackUserId = "";
  host.memberRole = "";
  host.memberAffiliation = "";
  host.memberResearchBranch = "";
  host.memberResearchTopics = "";
  host.memberProjects = "";
  host.memberHoursPerWeek = "";
  host.memberLocation = "";
  host.memberTimezone = "";
  host.memberPersonalWebsite = "";
  host.memberNotes = "";
  host.memberPrivilegeLevel = null;
  host.paperMentorHidden = false;
  host.memberId = null;
  host.memberDisplayName = null;
  host.memberImpersonatedBy = null;
  host.memberImpersonationError = null;
  host.adminBotOnboarding = null;
  host.adminBotOnboardingAcknowledged = true;
  host.loginMode = "signin";
  // Tear down the live gateway connection and drop the gateway token from the
  // in-memory + sessionStorage-scoped plumbing.
  host.client?.stop();
  host.client = null;
  host.connected = false;
  host.hello = null;
  host.password = "";
  host.applySettings({ ...host.settings, token: "" });
}

export async function signOutMember(host: MemberAuthHost): Promise<void> {
  const stored = loadStoredMemberSession();
  const baseUrl = resolveAdminBotBaseUrl(host.settings);
  clearLocalMemberSession(host);
  // Back to the landing page, and drop `?signedOut=login` so a reload does not reopen the gate.
  clearSignedOutView(host);
  // Local state must be gone before the first await. A new sign-in can finish while old token
  // revocation is pending; its identity and connection must not be cleared by that completion.
  await clearMemberDeviceToken(() => loadStoredMemberSession() === null);
  if (stored) {
    await logoutMember(stored.sessionToken, baseUrl);
    // Signing out while viewing as somebody else ends both sessions. Leaving the parked one alive
    // would keep an admin signed in on a token this browser has just forgotten it holds.
    if (stored.impersonator) {
      await logoutMember(stored.impersonator.sessionToken, baseUrl);
    }
  }
}

// Recovers a connect the gateway refused for want of a credential it accepts: it rejected this
// device's token (AUTH_DEVICE_TOKEN_MISMATCH), or we presented none at all (AUTH_TOKEN_MISSING).
// Neither is fixable by retrying the same way -- the device is no longer paired, the token was
// revoked, the shared secret rotated so the issuer stamp is stale, or the token was never minted.
// The member is still signed in, which is the one credential that can produce a new one.
//
// Minting a replacement is the only recovery path. Falling back to the shared gateway secret
// would put a server-wide bearer credential back into a member-facing response.
//
// Returns true when the caller should reconnect.
export async function recoverFromRejectedDeviceToken(host: MemberAuthHost): Promise<boolean> {
  const stored = loadStoredMemberSession();
  if (!stored) {
    return false;
  }
  await clearMemberDeviceToken();
  if (await ensureMemberDeviceToken(host, stored.sessionToken)) {
    // Clear any stale shared token so the reconnect authenticates as the device, matching the
    // post-login state connectAsMember establishes.
    host.applySettings({ ...host.settings, token: "" });
    return true;
  }
  return false;
}

// Signing out must also drop the device's gateway token: it outlives the member session otherwise,
// leaving a credential on the machine that still reaches the gateway with the signed-out member's
// scopes. Best-effort — a browser with no device identity has nothing to clear.
async function clearMemberDeviceToken(shouldClear: () => boolean = () => true): Promise<void> {
  if (typeof crypto === "undefined" || !crypto.subtle) {
    return;
  }
  try {
    const identity = await loadOrCreateDeviceIdentity();
    if (shouldClear()) {
      clearDeviceAuthToken({ deviceId: identity.deviceId, role: "operator" });
    }
  } catch {
    // No device identity to clear.
  }
}

export function openChangePassword(host: MemberAuthHost): void {
  host.changePasswordCurrent = "";
  host.changePasswordNew = "";
  host.changePasswordConfirm = "";
  host.changePasswordError = null;
  host.changePasswordNotice = null;
}

export function closeChangePassword(host: MemberAuthHost): void {
  host.changePasswordCurrent = "";
  host.changePasswordNew = "";
  host.changePasswordConfirm = "";
  host.changePasswordError = null;
}

export async function submitChangePassword(host: MemberAuthHost): Promise<void> {
  host.changePasswordNotice = null;
  if (!host.changePasswordCurrent || !host.changePasswordNew) {
    host.changePasswordError = t("login.member.changePassword.errorRequired");
    return;
  }
  if (host.changePasswordNew.length < MIN_CLAIM_PASSWORD_LENGTH) {
    host.changePasswordError = t("login.member.errorTooShort", {
      min: String(MIN_CLAIM_PASSWORD_LENGTH),
    });
    return;
  }
  if (host.changePasswordNew !== host.changePasswordConfirm) {
    host.changePasswordError = t("login.member.errorMismatch");
    return;
  }
  const stored = loadStoredMemberSession();
  if (!stored) {
    host.changePasswordError = t("login.member.changePassword.errorAuthFailed");
    return;
  }
  host.changePasswordBusy = true;
  host.changePasswordError = null;
  try {
    const baseUrl = resolveAdminBotBaseUrl(host.settings);
    const result = await changeMemberPassword(
      host.changePasswordCurrent,
      host.changePasswordNew,
      stored.sessionToken,
      baseUrl,
    );
    if (!result.ok) {
      host.changePasswordError = changePasswordErrorMessage(result.kind);
      return;
    }
    host.changePasswordCurrent = "";
    host.changePasswordNew = "";
    host.changePasswordConfirm = "";
    await signOutMember(host);
    host.loginMode = "signin";
    host.memberFormError = null;
    host.passwordResetDone = true;
    goToSignedOutView(host, "login");
  } finally {
    host.changePasswordBusy = false;
  }
}

function changePasswordErrorMessage(kind: AuthErrorKind): string {
  switch (kind) {
    case "rate-limited":
      return t("login.member.changePassword.errorRateLimited");
    case "unreachable":
      return t("login.member.changePassword.errorUnreachable");
    case "weak-password":
      return t("login.member.errorTooShort", { min: String(MIN_CLAIM_PASSWORD_LENGTH) });
    default:
      return t("login.member.changePassword.errorAuthFailed");
  }
}

// Called from the welcome screen's per-step "I've read this" button. The server owns the
// checklist, so the rebuilt copy it returns replaces the local one rather than being patched in
// place -- that keeps `current_step` and the remaining count honest after each acknowledgement.
export async function acknowledgeOnboardingStepForMember(
  host: MemberAuthHost,
  stepId: string,
): Promise<void> {
  const stored = loadStoredMemberSession();
  if (!stored) {
    return;
  }
  const result = await acknowledgeOnboardingStep(
    stepId,
    stored.sessionToken,
    resolveAdminBotBaseUrl(host.settings),
  );
  if (result.ok) {
    host.adminBotOnboarding = result.value;
  }
}

// Called from the dashboard warning card's "I have read this" button. Unlike the old popup's
// dismiss, this is the only way the card goes away — closing/navigating off the dashboard does
// not count, and neither does finishing every step (see MANDATORY_PROFILE_FIELDS-style framing
// in dashboard.ts: acknowledgement and completion are tracked separately on purpose).
export function acknowledgeOnboardingChecklist(host: MemberAuthHost): void {
  if (host.memberId) {
    markOnboardingChecklistAcknowledged(host.memberId);
  }
  host.adminBotOnboardingAcknowledged = true;
}

// Called from the welcome screen's per-step "Mark done"/"Undo" toggle. Completion is
// self-attested by design — no external service (LinkedIn included) can verify these steps, so
// the member's own word is the source of truth, and it is what the onboarding nudge keys off.
export async function toggleOnboardingStep(
  host: MemberAuthHost,
  stepId: string,
  complete: boolean,
): Promise<void> {
  const stored = loadStoredMemberSession();
  if (!stored || !host.memberId || host.adminBotOnboardingBusyStepId) {
    return;
  }
  host.adminBotOnboardingBusyStepId = stepId;
  host.adminBotOnboardingError = null;
  try {
    const result = await setOnboardingStep(
      host.memberId,
      stepId,
      complete,
      stored.sessionToken,
      resolveAdminBotBaseUrl(host.settings),
    );
    if (!result.ok) {
      host.adminBotOnboardingError =
        result.kind === "unreachable"
          ? "The AdminBot service is unreachable — try again in a moment."
          : "Couldn't update this step — sign in again and retry.";
      return;
    }
    host.adminBotOnboarding = result.value.onboarding ?? host.adminBotOnboarding;
  } finally {
    host.adminBotOnboardingBusyStepId = null;
  }
}
