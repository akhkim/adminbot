import { createHash, randomUUID } from "node:crypto";
import type { CheckinCalendarReader } from "../connectors/calendar-checkin.js";
import type {
  CalendarMembershipReader,
  CalendarAccessReader,
} from "../connectors/calendar-membership.js";
import {
  classifyMailSendFailure,
  gogFailedBeforeSending,
  needsOperatorForMailFailure,
} from "../connectors/mail-send-failure.js";
import type { PaperMentorUpload } from "../connectors/papermentor-uploads.js";
import type { ReverseGeocoder } from "../connectors/reverse-geocode.js";
import type { SlackReactionReader } from "../connectors/slack-conversations.js";
import type { AdminBotExternalCollaboratorSubgroup } from "../contracts/actions.js";
import {
  adminBotActionTypes,
  ADMINBOT_ONBOARDING_CATCH_UP_ROUND,
  adminBotHasBeenOnboardEmailed,
  adminBotIsAlumniType,
  adminBotTimelineEntryTarget,
  ADMINBOT_REC_LETTER_CHANNEL,
  adminBotDormantChaseMemberTypes,
  adminBotIsAlumniMember,
  adminBotIsDirectCollaborator,
  adminBotProjectChannelName,
  adminBotRecLetterChannelWindowMonths,
  adminBotNormalizePaperAlias,
  adminBotPaperAliasMaxLength,
  adminBotNudgeRosterDecision,
  adminBotLocationPermissions,
  adminBotReceivesNudges,
  ADMINBOT_MAX_FINANCIAL_SUPPORT_ROWS,
  ADMINBOT_MAX_FINANCIAL_SUPPORT_TEXT,
  adminBotFinancialSupportCategories,
  isAdminBotFullMember,
  type AdminBotLocationPermission,
  type AdminBotMandatoryProfileField,
  type AdminBotProfileReminderScope,
} from "../contracts/actions.js";
import type {
  AdminBotAccessGrant,
  AdminBotAccountRegistration,
  AdminBotActionProposal,
  AdminBotActionType,
  AdminBotApprovalRequest,
  AdminBotAuditEvent,
  AdminBotAuthSession,
  AdminBotCvChangeEvent,
  AdminBotRegistrationStatus,
  AdminBotExecutionRequest,
  AdminBotExecutionResult,
  AdminBotLabMember,
  AdminBotLabMemberInput,
  AdminBotLogisticsAttachment,
  AdminBotLogisticsRequest,
  AdminBotLogisticsRequestInput,
  AdminBotLogisticsRequestStatus,
  AdminBotMemberCredential,
  AdminBotMemberOnboardingStep,
  AdminBotMemberActivityCounts,
  AdminBotMemberProfileOverviewRow,
  AdminBotMemberTimelineCounts,
  AdminBotMemberNudgeChannel,
  AdminBotOnboardingCycleReason,
  AdminBotMemberNudgeRequest,
  AdminBotPaperAuthorNudgeRequest,
  AdminBotMemberNudgeResult,
  AdminBotMemberNudgeDelivery,
  AdminBotMemberNudgeSkip,
  AdminBotMemberOnboarding,
  AdminBotLocationDrift,
  AdminBotLocationSource,
  AdminBotMemberLocationEntry,
  AdminBotMeetingAttendee,
  AdminBotMeetingHead,
  AdminBotMeetingRecord,
  AdminBotMeetingRecordInput,
  AdminBotMeetingSeries,
  AdminBotMemberNotification,
  AdminBotOpenReviewCycleRecord,
  AdminBotOpenReviewMilestoneRecord,
  AdminBotPaperArtifactLinks,
  AdminBotPaperNudge,
  AdminBotPaperRecord,
  AdminBotPasswordReset,
  AdminBotPaperRecordInput,
  AdminBotPaperStep,
  AdminBotProfilePhotoAssessment,
  AdminBotProfilePhotoPolishVariant,
  AdminBotRemovePendingRequest,
  AdminBotRiskTier,
  AdminBotSettings,
  AdminBotPracticeAccount,
  AdminBotSettingsInput,
  AdminBotVenueIndexStatus,
  AdminBotVenuePaper,
  AdminBotVenueSource,
  AdminBotStoredProposal,
  AdminBotPrivilegeLevel,
} from "../contracts/actions.js";
import {
  adminBotNudgeEscalateAfterDays,
  adminBotOnboardingFirstChaseDays,
  adminBotOnboardingRepeatChaseDays,
  adminBotExternalCollaboratorSubgroups,
  adminBotMandatoryProfileFieldLabels,
  adminBotMemberAnswerableProfileFields,
  adminBotMemberRoles,
  adminBotMemberStatuses,
  adminBotPaperPresentationTypes,
  adminBotPaperVenueDecisions,
  ADMINBOT_DEADLINE_TIME_PATTERN,
  ADMINBOT_ELEVATOR_PITCH_MAX,
  ADMINBOT_MAX_LABEL_LENGTH,
  adminBotTimeOffKinds,
  isAdminBotTimezone,
} from "../contracts/actions.js";
import { adminBotIsAdminOrAbove, adminBotIsMaintainer } from "../contracts/actions.js";
import {
  paperRecordSlotId,
  paperSlotId,
  parseSlotId,
  profileSlotId,
  type AdminBotLoginEvent,
  type AdminBotLoginLocation,
  type AdminBotRecentUpdate,
  type AdminBotUpdateEvent,
  type AdminBotUpdateSource,
  type AdminBotUpdateSubject,
} from "../contracts/activity-log.js";
import type { AdminBotApiToken, AdminBotApiTokenUsage } from "../contracts/api-tokens.js";
import {
  ADMINBOT_BADGE_CATEGORY_MAX,
  ADMINBOT_BADGE_DESCRIPTION_MAX,
  ADMINBOT_BADGE_EVIDENCE_MAX,
  ADMINBOT_BADGE_RATIONALE_MAX,
  adminBotDefaultBadgeDefinitions,
  normalizeBadgeFamilyKey,
  type AdminBotAssignedBadge,
  type AdminBotBadgeAssignment,
  type AdminBotBadgeDefinition,
  type AdminBotBadgeDefinitionInput,
  type AdminBotBadgeNomination,
  type AdminBotBadgeNominationStatus,
  type AdminBotBadgeNominationView,
  type AdminBotBadgeSuggestion,
  type AdminBotBadgeSuggestionInput,
  type AdminBotBadgeSuggestionStatus,
  type AdminBotBadgeSuggestionView,
} from "../contracts/badges.js";
import {
  isAdminBotConferenceFundingNeed,
  isAdminBotConferenceTripIntent,
  type AdminBotConferenceTripRecord,
} from "../contracts/conference-trips.js";
import { resolveAdminBotControlUiUrl } from "../contracts/control-ui.js";
import { adminBotIsPersonalCorrespondenceEmail } from "../contracts/correspondence-email.js";
import {
  deadlineProposalDuplicateKey,
  defaultDeadlineArchival,
  isDeadlinePublicationPayload,
  validateDeadlineProposalInput,
  validateDeadlineSubmitterContact,
  type DeadlineSubmitterContact,
  type DeadlineProposalInput,
  type DeadlineProposalView,
  type DeadlinePublicationPayload,
  type PublishedDeadlineRecord,
} from "../contracts/deadline-proposals.js";
import { stageProposalConflict } from "../contracts/deadline-proposals.stage.js";
import type { DeadlineRecommendationInput } from "../contracts/deadline-recommendations.js";
import { adminBotDriveFileId, type AdminBotDriveProbe } from "../contracts/drive-links.js";
import type {
  AdminBotEmailReviewItem,
  AdminBotEmailReviewPaperflowCandidate,
  AdminBotEmailReviewResolution,
  AdminBotReminderReplyMatch,
  AdminBotReminderReplyReading,
  AdminBotReminderReplyTarget,
  AdminBotResolvedEmailReviewItem,
} from "../contracts/email-review.js";
import {
  adminBotEmailAddressProblem,
  adminBotEngagementAudienceOf,
  adminBotEngagementAudiences,
  adminBotLongTermReminderGate,
  adminBotStandingReminderKind,
  type AdminBotEngagementAudience,
  type AdminBotEngagementPolicy,
  type AdminBotEngagementPolicyEntry,
  type AdminBotLongTermReminderGate,
  type AdminBotMemberEngagement,
  type AdminBotLongTermReminderKind,
  adminBotMemberEngagement,
  renderEngagementReminder,
  resolveEngagementPolicy,
  validateEngagementPolicyOverrides,
} from "../contracts/engagement.js";
import {
  adminBotFeedbackCommentMax,
  adminBotFeedbackId,
  adminBotFeedbackMaxRating,
  adminBotFeedbackMinRating,
  summarizeAdminBotFeedback,
  type AdminBotFeedbackEntry,
  type AdminBotFeedbackSummary,
} from "../contracts/feedback.js";
import type { SlidesWorkingGroupsSource } from "../contracts/google-slides.js";
import {
  adminBotDefaultGroupMeeting,
  adminBotGroupMeetingNudgeWindowHours,
  hoursUntilGroupMeeting,
  isGroupMeetingNudgeDue,
  resolveGroupMeetingTopic,
  type GroupMeetingSchedule,
} from "../contracts/group-meeting.js";
import type { DiscoveryPosition } from "../contracts/lab-sharing-discovery-cursor.js";
import type { LabSharingDiscoveryQuery } from "../contracts/lab-sharing-discovery.js";
import type { LabHelpInterest } from "../contracts/lab-sharing-interest.js";
import type { LabDirectorStatus } from "../contracts/lab-sharing-status.js";
import type { LabHelpRequest } from "../contracts/lab-sharing.js";
import type { AdminBotLocationShareRecord } from "../contracts/lab-travel.js";
import { LAST_MAINTAINER_REFUSAL, leavesNoMaintainer } from "../contracts/maintainers.js";
import {
  type AnnouncementInput,
  type AnnouncementState,
  type AnnouncementResult,
  validMaintenanceNotice,
} from "../contracts/maintenance.js";
import type {
  AdminBotMeetingCheckin,
  AdminBotMeetingCheckinCalendarReport,
  AdminBotMeetingCheckinLink,
} from "../contracts/meeting-checkins.js";
import {
  findDuplicateMembers,
  absorbedIdentity,
  memberOwnEmails,
  planMemberMerge,
  type MemberDuplicatePair,
  type MemberMergeConflict,
} from "../contracts/member-duplicates.js";
import {
  adminBotCalendarEmail,
  adminBotCalendarShareEmail,
  adminBotAlumniOutreachEmail,
  adminBotOutreachEmail,
  adminBotSlackInviteEmail,
} from "../contracts/member-outreach-email.js";
import {
  ANNOTATION_LANGUAGE_OPTIONS,
  normalizeMemberProfileValues,
} from "../contracts/member-profile-values.js";
import {
  type AdminBotMemberRequest,
  type AdminBotMemberRequestStatus,
  readAdminBotMemberRequest,
} from "../contracts/member-requests.js";
import { parseAdminBotMemberRoles } from "../contracts/member-roles.js";
import type { MemberRosterQuery } from "../contracts/member-roster.js";
import type { OpenReviewCitationCheckStore } from "../contracts/openreview-citation-checks.js";
import {
  ADMINBOT_OPPORTUNITY_TEXT_MAX,
  isAdminBotOpportunityDeadline,
  type AdminBotOpportunityDiscovery,
  validateAdminBotOpportunity,
  type AdminBotOpportunity,
  type AdminBotOpportunityInput,
  type AdminBotOpportunityStatus,
  type AdminBotOpportunityView,
} from "../contracts/opportunities.js";
import {
  adminBotArxivId,
  adminBotOpenReviewForumId,
  adminBotTitlesLookLikeTheSamePaper,
  type AdminBotArtifactProbe,
} from "../contracts/paper-artifact-links.js";
import {
  adminBotAttendanceStates,
  adminBotAttendeeKey,
  adminBotNudgeDomains,
  adminBotReimbursementStates,
  type AdminBotConferenceAttendeeRecord,
  ADMINBOT_ALUMNI_TEMPLATE_ID,
  ADMINBOT_WORKSHOP_NUDGE_PASS_MARKER,
  adminBotAlumniSlackInviteDelayDays,
  type AdminBotNudgeDomain,
  type AdminBotNudgeLedgerRecord,
  type AdminBotPaperReimbursementRecord,
  type AdminBotSocialConsentRecord,
  type AdminBotSocialDraftRecord,
  type AdminBotWorkshopMatchRun,
} from "../contracts/paper-cycle.js";
import { isPaperImpactSlot } from "../contracts/paper-impact.js";
import type { PaperAiTextCheckStore } from "../contracts/paper-integrity-checks.js";
import {
  adminBotPaperAcceptanceNeedsOverleafReason,
  adminBotPaperSlotBranchPriority,
  adminBotPaperSlotVerifier,
  isAdminBotPaperAcceptanceUnblocked,
  validateAdminBotPaperSlotUrl,
  type AdminBotPaperSlot,
  type AdminBotPaperSlotVerifier,
  type AdminBotPaperSlotInput,
  type AdminBotPaperSlotOwner,
  type AdminBotPaperSlotRecord,
} from "../contracts/paper-slots.js";
import {
  adminBotWeeklyUpdateBodyMax,
  adminBotWeekStart,
  buildWeeklyUpdateMessage,
  findWeeklyUpdateGaps,
  type AdminBotPaperWeeklyUpdate,
  type AdminBotWeeklyUpdateGap,
} from "../contracts/paper-weekly-updates.js";
import {
  adminBotPaperflowEvidenceMinConfidence,
  adminBotPaperflowStageRegistry,
  adminBotPaperflowStages,
  adminBotPaperflowSubjectId,
  isAdminBotPaperflowStage,
  type AdminBotPaperflowEvidenceRecord,
  type AdminBotPaperflowStage,
} from "../contracts/paperflow-stages.js";
import { normalizePersonName } from "../contracts/person-names.js";
import { missingMandatoryProfileFields } from "../contracts/profile-completion.js";
import type { RecLetterAttestationStore } from "../contracts/rec-letter-attestations.js";
import type { RecLetterFreezeIncidentStore } from "../contracts/rec-letter-freezes.js";
import type { ReferenceScanStore } from "../contracts/reference-scans.js";
import type { AdminBotReimbursementFunder } from "../contracts/reimbursement-rules.js";
import { CONCUR_STEPS } from "../contracts/reimbursement-steps.js";
import type { ScheduledMemberChangeStore } from "../contracts/scheduled-member-changes.js";
import { paperTargetsVenue } from "../contracts/venue-targets.js";
import type { createCollaboratorChatRequestStore } from "../persistence/collaborator-chat-requests.js";
import type { DiscoveredHelpRequest } from "../persistence/lab-sharing-discovery.js";
import type { AdminBotPosterPrintStore } from "../persistence/poster-printing.js";
import type { ReimbursementStepsStore } from "../persistence/reimbursement-steps.js";
import type { RowVersionedTable } from "../persistence/sqlite.row-versions.js";
import type { CalendarEventsReader } from "../workflows/calendar/events.js";
import { resolveLabCalendar } from "../workflows/calendar/lab-calendar.js";
import { memberAddresses } from "../workflows/calendar/standing-meetings.js";
import {
  deadlineBoardEntryId,
  deadlineInputFromBoardEntry,
} from "../workflows/deadlines/board-entry.js";
import { DEADLINE_VENUES } from "../workflows/deadlines/generated/dataset.js";
import {
  isDeadlineMilestoneId,
  reconcileDeadlineMilestones,
} from "../workflows/deadlines/member-milestones.js";
import { mergePublishedDeadlines } from "../workflows/deadlines/published-dataset.js";
import {
  adminBotRecLetterReminderLeadDays,
  adminBotRecLetterReminderMaxWithinDays,
  type RecLetterReminderTier,
  recLetterReminderBody,
  recLetterReminderLedgerSubject,
  recLetterReminderSubject,
  recLetterRemindersDue,
} from "../workflows/logistics/rec-letter-reminders.js";
import {
  byUrgency,
  deadlineInstant,
  isLetterStatusSubmitted,
  prepareLogisticsRequest,
  withoutAttachmentBytes,
  withCurrentLogisticsDeadline,
} from "../workflows/logistics/requests.js";
import {
  clearSettledRequestFiles,
  signedDocumentEmailBody,
  signedDocumentEmailSubject,
  storedRequestBytes,
  validateSignedDocuments,
} from "../workflows/logistics/signed-documents.js";
import {
  resolveUrgentSignatureLeadDays,
  storedSignatureLedgerSubject,
  storedSignatureNotice,
  storedSignaturesDue,
  type StoredSignatureDue,
} from "../workflows/logistics/urgent-signature.js";
import {
  absenceStreakKey,
  adminBotMeetingAbsenceStreak,
  adminBotMeetingNudgeMaxAgeDays,
  buildMeetingAttendanceMessage,
  consecutiveAbsences,
  groupMeetingOccurrences,
  meetingAudience,
  streakMeetings,
  type AdminBotMeetingAbsence,
} from "../workflows/meetings/attendance-nudge.js";
import { mergeAttendance } from "../workflows/meetings/attendance.js";
import {
  byMostRecent,
  meetingSeriesKey,
  meetsDurationFloor,
  mergeMeeting,
  normalizedMeetingStartedAt,
  redactMeetingForMember,
  summarizeMeetingSeries,
  validateMeeting,
} from "../workflows/meetings/records.js";
import {
  adoptionSummary,
  lastSelfEditAt,
  projectAdoption,
  selfFilledFieldCount,
  changedProfileFields,
  stampFieldProvenance,
  type AdminBotWriteOrigin,
} from "../workflows/members/adoption.js";
import { hasCurrentOrUpcomingAvailability } from "../workflows/members/availability.js";
import { validateBirthday } from "../workflows/members/birthday.js";
import { collaboratorSubgroupAccess } from "../workflows/members/collaborator-subgroups.js";
import { isDoNotContact } from "../workflows/members/do-not-contact.js";
import type { ExternalSlackUserReader } from "../workflows/members/external-slack-photos.js";
import { travelConferenceSites } from "../workflows/members/lab-travel.js";
import {
  localEventAudience,
  remainingAttendees,
  type LocalEventAudience,
} from "../workflows/members/local-event-audience.js";
import {
  detectLocationDrift,
  deviceObservationFor,
  isNewObservation,
  latestBySource,
  observationFor,
  selfReportedChange,
} from "../workflows/members/location-history.js";
import { type AdminBotMapCoverage, buildMapCoverage } from "../workflows/members/map-coverage.js";
import type { MeetupPlace } from "../workflows/members/meetups.js";
import {
  ADMINBOT_MAP_VISIBILITIES,
  memberMapMemo,
  memberMapVisibility,
  type AdminBotCityCentroidResolver,
  type AdminBotMemberMap,
} from "../workflows/members/member-map.js";
import {
  buildMemberRosterIndex,
  selectMemberRosterPage,
} from "../workflows/members/member-roster.js";
import { summarizeLabMember } from "../workflows/members/member-summary.js";
import {
  dormantChaseDue,
  isChaseableMember,
  planEngagementReminder,
  planOnboardingFollowUp,
  type EngagementReminderDecision,
  type OnboardingFollowUpPlan,
  type OnboardingFollowUpStep,
} from "../workflows/members/onboarding-followup.js";
import type { OneOnOneFolderReader } from "../workflows/members/one-on-one-folder.js";
import {
  PUBLIC_CHANNEL_INACTIVITY_DEFAULT_DAYS,
  PUBLIC_CHANNEL_INACTIVITY_MAX_DAYS,
  PUBLIC_CHANNEL_INACTIVITY_MIN_DAYS,
} from "../workflows/members/public-channel-inactivity.js";
import {
  classifyMemberThemes,
  isThemeMeetingEligible,
  memberThemeIds,
  RESEARCH_THEME_IDS,
  RESEARCH_THEMES,
  type ResearchThemeId,
  themeMeetings,
  type ThemeMatch,
} from "../workflows/members/research-themes.js";
import type { SlackDirectoryReader } from "../workflows/members/slack-roster-sync.js";
import { slackStopReply, type SlackStopCommand } from "../workflows/members/slack-stop.js";
import {
  type AdminBotThemedMeeting,
  matchMeetingsForChannel,
  matchTopicChannels,
  topicOfChannel,
  type AdminBotTopicChannelPrefix,
} from "../workflows/members/topic-channels.js";
import {
  buildTravelHistory,
  type AdminBotTravelHistory,
} from "../workflows/members/travel-history.js";
import {
  type AdminBotNudgeCampaign,
  type AdminBotNudgeCampaignInfo,
  type AdminBotNudgeCampaignMode,
  type AdminBotNudgeCampaignRefusal,
  type AdminBotNudgeCampaignResult,
  campaignSubjectId,
  firstName,
  isCampaignRefusal,
  runNudgeCampaign,
} from "../workflows/nudges/campaign.js";
import { ADMINBOT_NUDGE_CAMPAIGNS } from "../workflows/nudges/campaigns.js";
import {
  cleanNudgeMessage,
  renderEmailNudge,
  renderSlackNudge,
  type NudgeLink,
} from "../workflows/nudges/nudge-format.js";
import type { PendingUpdateConfig } from "../workflows/nudges/pending-update.js";
import type { ProfessorDigestConfig } from "../workflows/nudges/professor-digest.js";
import { profilePhotoCampaign } from "../workflows/nudges/profile-photo-nudge.js";
import { templateForMemberType } from "../workflows/onboarding/member-type-template.js";
import {
  planOnboardingSweep,
  type OnboardingSweepPlan,
} from "../workflows/onboarding/onboarding-sweep.js";
import {
  acknowledgeOnboardingStep,
  buildInitialOnboarding,
  findOnboardingStep,
  isOnboardingStepComplete,
  onboardingStepIds,
  onboardingReopenReason,
  resolveMemberOnboarding,
  setOnboardingStepStatus,
} from "../workflows/onboarding/onboarding.js";
import {
  authorMemberIds,
  authorNamesFromLinks,
  buildAuthorLinks,
} from "../workflows/papers/author-links.js";
import { withPaperCameraReadyDeadlines } from "../workflows/papers/camera-ready-deadlines.js";
import {
  buildConferenceAttendance,
  canonicalConferenceTripKey,
  canonicalConferenceTrips,
  expectedConferenceAttendees,
  mergeConferenceAttendance,
  paperConferenceKey,
  type ConferenceAttendanceView,
} from "../workflows/papers/conference-attendance.js";
import {
  likelyDuplicatePapers,
  type LikelyDuplicateReason,
} from "../workflows/papers/duplicate-papers.js";
import { fillNewExternalProfiles } from "../workflows/papers/external-socials.js";
import {
  buildLabProjects,
  labProjectStatus,
  type AdminBotLabProject,
} from "../workflows/papers/lab-projects.js";
import {
  isProjectActive,
  summarizeProject,
  type AdminBotMyProjectSummary,
} from "../workflows/papers/my-projects.js";
import { nudgeIntervalMs, trimNudgeBatch } from "../workflows/papers/nudge-policy.js";
import {
  memberRelevanceNeedles,
  textMatchesNeedles,
} from "../workflows/papers/openreview-matching.js";
import {
  evidenceFromCitationChecks,
  matchPaperEvidence,
  normalizedTitle,
  openReviewStageProofs,
  planOpenReviewSync,
  refreshedCameraReadyDue,
  type OpenReviewEvidence,
  type OpenReviewFieldChange,
} from "../workflows/papers/openreview-paper-sync.js";
import {
  buildOpenReviewUpdatesNotice,
  openReviewUpdatesFor,
  type OpenReviewUpdate,
} from "../workflows/papers/openreview-updates.js";
import {
  buildOutreachReadyMessage,
  outreachReadyVenues,
  type OutreachReadyVenue,
} from "../workflows/papers/outreach-ready.js";
import {
  type AcceptanceRow,
  type OutreachConfig,
  type OutreachDraft,
  OUTREACH_SUMMARY_MAX,
  acceptanceRows,
  composeOutreach,
  normalizeOutreachSummary,
} from "../workflows/papers/paper-outreach.js";
import {
  memberOwnsPaper,
  paperIdsByOwner,
  rosterNameCounts,
} from "../workflows/papers/paper-ownership.js";
import {
  buildCameraReadyNotice,
  cameraReadyDeadline,
  isPaperConferenceOver,
  openReviewPaperHistory,
  openReviewPaperQueue,
  proofreadingPaperQueue,
  rankPaperQueue,
} from "../workflows/papers/paper-queue.js";
import { duePaperNudges } from "../workflows/papers/paper-reminder-nudges.js";
import {
  paperForResponse,
  withheldArtifactWriteError,
  withoutTimeline,
} from "../workflows/papers/paper-response.js";
import { planPaperBackfill } from "../workflows/papers/paper-slot-backfill.js";
import {
  actionablePaperSlots,
  applyPaperSlotWrite,
  blankPaperSlot,
  boundSnooze,
  buildNudgeMessage,
  paperNudgeUrl,
  paperSlotsAlreadyIn,
  type NudgeDoneItem,
  draftConsentState,
  isAdminBotPaperSlot,
  isConferenceBranchOpen,
  isCycleClosed,
  isNudgeDue,
  isPaperClosed,
  isPaperDormant,
  missingAcceptanceDetails,
  paperSlotProgress,
  paperSlotRows,
  redactPaperSlots,
  resolveConsentAudience,
  shouldEscalate,
  waivePaperSlot,
  type NudgeItem,
} from "../workflows/papers/paper-slots.js";
import { derivePaperStage, isStageAhead } from "../workflows/papers/paper-stage.js";
import {
  openPaperflowStage,
  paperflowRecipient,
  paperflowStageAsksAuthor,
  paperflowStageEmail,
} from "../workflows/papers/paperflow-stages.js";
import { applyPiReviewAcks } from "../workflows/papers/pi-review-ack.js";
import {
  paperFeedbackHistory,
  paperFeedbackQueue,
  paperImpactQueue,
  piReviewHistory,
} from "../workflows/papers/pi-review.js";
import {
  buildPiReviewNotice,
  isAwaitingPiReview,
  piReviewLedgerSubject,
  piReviewQueue,
  type PiReviewRow,
} from "../workflows/papers/pi-review.js";
import { posterPrintConferenceKey } from "../workflows/papers/poster-printing.js";
import {
  type Publication,
  type PublicationExclusion,
  type VenueOption,
  acceptedVenueOf,
  collectVenues,
  renderPublicationDigest,
  venueKey,
  selectPublications,
} from "../workflows/papers/publication-list.js";
import {
  emptyTalkMaterialsConfig,
  resolveTalkMaterials,
  talkMaterialReminders,
  withTalkSlidesDetail,
  type AdminBotTalkMaterialsConfig,
  type AdminBotTalkMaterialsView,
} from "../workflows/papers/talk-materials.js";
import { PaperTableSnapshot, type PaperRowReader } from "./paper-table-snapshot.js";
import {
  currentPracticeActor,
  PRACTICE_NOT_SENT_REASON,
  practicePayloadPreview,
} from "./practice-mode.js";
import { ReadModelMemo } from "./read-model-memo.js";
import { cleanRunMetrics } from "./run-metrics.js";
import {
  enforceActiveChannels,
  isActiveChannelEligible,
  type ActiveChannelReader,
} from "./service.active-channels.js";
import { activenessInviteBlock } from "./service.activeness.js";
import {
  automationHealthIssues,
  openReviewRejectedLogins,
  SLACK_CONNECT_INVITE_REASONS,
  slackInviteBlockFor,
  slackInviteBlocks,
  type AutomationHealthIssue,
  type SlackInviteBlock,
} from "./service.automation-health.js";
import {
  birthdayProposalStillCurrent,
  reconcileBirthdayEvent,
  reconcileExecutedBirthday,
} from "./service.birthday.js";
import {
  calendarMembershipWriteError,
  grantLabCalendarAccess,
  ineligibleCalendarEmails,
  isRestrictedCalendarEvent,
  syncCalendarMembership,
} from "./service.calendar-membership.js";
import { reconcileCameraReadyCalendar } from "./service.camera-ready.js";
import { beginCollaboratorChatExecution } from "./service.collaborator-chats.js";
import {
  recommendationDirectory,
  previewRecommendation,
  sendRecommendation,
} from "./service.deadline-recommendations.js";
import {
  duplicateCarryOver,
  duplicateCheckAskKey,
  duplicateCheckBody,
  duplicateCheckLookbackDays,
  duplicateCheckOutcomeKey,
  duplicateCheckRunLimit,
  duplicateCheckSubject,
  duplicateCheckVerdict,
  duplicatePairKey,
  duplicateSubmissionId,
  mergedPaperRecord,
  parseDuplicateCheckAsk,
  parseDuplicateCheckOutcome,
  type DuplicateCheckOutcomePayload,
  type DuplicateCheckReading,
  type DuplicateCheckSent,
} from "./service.duplicate-check.js";
import {
  runExternalSlackPhotoSync,
  type ExternalSlackPhotoOptions,
} from "./service.external-slack-photos.js";
import { LabSharingInvites } from "./service.lab-sharing-invites.js";
import { LabSharingService } from "./service.lab-sharing.js";
import { LabTravelService } from "./service.lab-travel.js";
import { inviteLocalLunches } from "./service.local-lunches.js";
import { checkinNoteWriteError, syncCheckinCalendar } from "./service.meeting-checkin-calendar.js";
import { MeetingCheckinService } from "./service.meeting-checkins.js";
import { type IntroRunResult, MeetupService } from "./service.meetups.js";
import {
  ONE_ON_ONE_FOLDER_POLICY_APPROVER,
  runOneOnOneFolderCheck,
  type OneOnOneFolderRunResult,
} from "./service.one-on-one-folders.js";
import { nudgePaperAuthors, type PaperAuthorNudgeResult } from "./service.paper-author-nudge.js";
import { sweepPendingUpdate, type PendingUpdateSweepResult } from "./service.pending-update.js";
import {
  paperImpactSlotWrite,
  piApprovalImpactDenial,
  piReviewAckedKeys,
  piReviewSlotDenial,
  writePiReviewAck,
} from "./service.pi-review.js";
import { PosterPrintingService } from "./service.poster-printing.js";
import {
  sweepProfessorDigest,
  type ProfessorDigestSweepResult,
} from "./service.professor-digest.js";
import {
  runPublicChannelInactivitySweep,
  type PublicChannelInactivityReader,
} from "./service.public-channel-inactivity.js";
import { RecLetterEligibilityService } from "./service.rec-letter-eligibility.js";
import {
  applyAdminLetterConfirmation,
  confirmLetterSubmitted,
  type LetterConfirmDeps,
  type RecLetterOverdueConfig,
  type RecLetterOverdueSweepResult,
  resolveRecLetterOverdueNotification,
  sweepRecLetterOverdueConfirmations,
  undoLetterConfirmation,
} from "./service.rec-letter-overdue.js";
import { ReimbursementStepsService } from "./service.reimbursement-steps.js";
import {
  isReminderReplyReading,
  listReminderSends,
  matchReminderSend,
  parseEmailReviewResolution,
  reminderReplyResolution,
  reminderReplySnoozeDays,
  reminderTargets,
  type ReminderSend,
} from "./service.reminder-replies.js";
import {
  applySummaryVerb,
  autoApplyReminderReply,
  bareAddress,
  executeReminderReplyApply,
  executeReminderReplyUndo,
  expectedReceipt,
  findUndoableApply,
  parseApplyPayload,
  parseSenderEvidence,
  reminderReplyConfirmationBody,
  reminderReplyReceiptSubject,
  safeAutoVerdict,
  sendReminderReplyNote,
  undoneBy,
  type ReminderReplyAutoDeps,
  type ReminderReplyAutoOutcome,
  type ReminderReplySenderEvidence,
} from "./service.reminder-reply-auto.js";
import { ScheduledMemberChangeService } from "./service.scheduled-member-changes.js";
import {
  listSlackReactionNudges,
  readSlackReactionAnswer,
  slackReactionAnswerPayload,
  slackReactionEmoji,
  slackReactionResolution,
  withSlackReactionLegend,
  type SlackReactionAnswerPayload,
  type SlackReactionAnswerRow,
  type SlackReactionNudge,
} from "./service.slack-reactions.js";
import { runSlackRosterSync, type SlackRosterSyncOptions } from "./service.slack-roster-sync.js";
import {
  affectsWorkingGroupsSlide,
  planSlidesWorkingGroups,
  proposeSlidesWorkingGroups,
  type SlidesWorkingGroupsPreview,
  type SlidesWorkingGroupsSyncResult,
} from "./service.slides-working-groups.js";
import { prepareSocialDraft, socialDraftSupersedes } from "./service.social-drafts.js";

// Ordinary approvals require an administrator; a recommendation is approved by its verified author.
type AdminBotApproverRole = Extract<AdminBotPrivilegeLevel, "admin"> | "recommender";

type AdminBotActionPolicy = {
  risk_tier: AdminBotRiskTier;
  requires_approval: boolean;
  approver_roles: AdminBotApproverRole[];
  min_approvals: number;
  auto_allowed?: boolean;
};

export type AdminBotServiceResponse<T> =
  | { ok: true; status: number; payload: T }
  | { ok: false; status: number; error: { message: string } };

export type AdminBotMeetingCursor = Pick<AdminBotMeetingRecord, "started_at" | "id">;

// Tables kept in their own contracts (the citation checkers', the letter freezes and attestations)
// so the store below stays one list.
type AdminBotCitationCheckStores = ReferenceScanStore &
  OpenReviewCitationCheckStore &
  PaperAiTextCheckStore &
  RecLetterFreezeIncidentStore &
  ScheduledMemberChangeStore &
  RecLetterAttestationStore;

export type AdminBotMeetingArtifactRecord = {
  file_id: string;
  file_name: string;
  meeting_id?: string;
  status: "attached" | "unmatched" | "empty";
  processed_at: string;
};

export type AdminBotServiceStore = AdminBotCitationCheckStores & {
  /**
   * Run `fn` as one write transaction: everything it writes commits together or not at all, and
   * no other connection writes in between. Optional: a store without it runs `fn` directly.
   */
  runInTransaction?<T>(fn: () => T): T;
  saveHelpInterest(interest: LabHelpInterest): void;
  listHelpInterests(): LabHelpInterest[];
  saveDirectorStatus(status: LabDirectorStatus | null): void;
  readDirectorStatus(): LabDirectorStatus | null;
  /** The broadcast archive, newest first. */
  listDirectorStatusHistory(limit?: number): LabDirectorStatus[];
  saveHelpRequest(request: LabHelpRequest): void;
  getHelpRequest(paperId: string): LabHelpRequest | undefined;
  listHelpRequests(): LabHelpRequest[];
  discoverHelpRequests(
    query: LabSharingDiscoveryQuery,
    after?: DiscoveryPosition,
  ): DiscoveredHelpRequest[];
  collaboratorChatRequestStore?(): ReturnType<typeof createCollaboratorChatRequestStore>;
  posterPrintStore?(): AdminBotPosterPrintStore;
  reimbursementStepsStore?(): ReimbursementStepsStore;
  saveProposal(proposal: AdminBotStoredProposal): void;
  getProposal(actionId: string): AdminBotStoredProposal | undefined;
  updateProposal(proposal: AdminBotStoredProposal): void;
  /** Oldest first; `offset` pages through the queue the approval panel works down. */
  listPending(limit?: number, offset?: number): AdminBotStoredProposal[];
  countPending(): number;
  listProposalsByType(type: AdminBotActionType): AdminBotStoredProposal[];
  saveDeadlineProposalSubmission(
    proposal: AdminBotStoredProposal,
    submitterMemberId: string,
    idempotencyKey: string,
  ): { proposal: AdminBotStoredProposal; created: boolean };
  /** The proposal saved under this key by `saveDeadlineProposalSubmission`, if any. Read only. */
  getDeadlineProposalSubmission?(
    submitterMemberId: string,
    idempotencyKey: string,
  ): AdminBotStoredProposal | undefined;
  replaceDeadlineProposalRevision(
    previous: AdminBotStoredProposal,
    next: AdminBotStoredProposal,
  ): void;
  savePublishedDeadline(record: PublishedDeadlineRecord): void;
  listPublishedDeadlines(): PublishedDeadlineRecord[];
  saveExecutionResult(result: AdminBotExecutionResult): void;
  getExecutionResult(actionId: string): AdminBotExecutionResult | undefined;
  getExecutionResultByIdempotencyKey(idempotencyKey: string): AdminBotExecutionResult | undefined;
  claimExecution(
    effectKey: string,
    actionId: string,
    claimedAt: string,
    staleBefore: string,
  ): boolean;
  releaseExecutionClaim(effectKey: string, actionId: string): void;
  saveLabMember(member: AdminBotLabMember): void;
  patchLabMemberAuthFields(
    memberId: string,
    // `updated_at` is optional: a stamp that is not an edit (a visit, a device zone) leaves it alone.
    patch: Partial<
      Pick<
        AdminBotLabMember,
        | "updated_at"
        | "last_login_at"
        | "last_login_country"
        | "last_login_continent"
        | "last_login_city"
        | "last_login_region"
        | "last_login_timezone"
        | "last_ip_observed_at"
        | "last_ip_suspected_vpn"
        | "last_device_tz"
        | "last_device_tz_at"
        | "device_city"
        | "device_region"
        | "device_country"
        | "device_located_at"
        | "location_permission"
        | "location_permission_at"
        | "last_seen_at"
        | "last_cli_at"
      >
    >,
  ): boolean;
  getLabMember(memberId: string): AdminBotLabMember | undefined;
  listLabMembers(page?: AdminBotListPage): AdminBotLabMember[];
  /** Changes whenever the roster may have; a store without it is re-read on every call. */
  labMemberVersion?(): number;
  searchUnclaimedRoster(query: string, limit: number): Array<{ id: string; name: string }>;
  listLabMemberSummaries(): AdminBotLabMemberSummary[];
  countLabMembers(q?: string): number;
  saveBadgeDefinition(badge: AdminBotBadgeDefinition): void;
  getBadgeDefinition(badgeId: string): AdminBotBadgeDefinition | undefined;
  listBadgeDefinitions(): AdminBotBadgeDefinition[];
  saveBadgeAssignment(assignment: AdminBotBadgeAssignment): void;
  getBadgeAssignment(memberId: string, familyKey: string): AdminBotBadgeAssignment | undefined;
  listBadgeAssignments(memberId?: string | string[]): AdminBotBadgeAssignment[];
  deleteBadgeAssignment(memberId: string, badgeId: string): boolean;
  saveOpportunity(opportunity: AdminBotOpportunity): void;
  getOpportunity(opportunityId: string): AdminBotOpportunity | undefined;
  listOpportunities(params?: {
    memberId?: string;
    status?: AdminBotOpportunityStatus;
  }): AdminBotOpportunity[];
  deleteOpportunity(opportunityId: string): boolean;
  saveMemberRequest(request: AdminBotMemberRequest): void;
  getMemberRequest(requestId: string): AdminBotMemberRequest | undefined;
  listMemberRequests(params?: {
    requestedBy?: string;
    status?: AdminBotMemberRequestStatus;
  }): AdminBotMemberRequest[];
  deleteMemberRequest(requestId: string): boolean;
  saveBadgeNomination(nomination: AdminBotBadgeNomination): void;
  getBadgeNomination(nominationId: string): AdminBotBadgeNomination | undefined;
  listBadgeNominations(params?: {
    memberId?: string;
    involvingMemberId?: string;
    nominatedBy?: string;
    status?: AdminBotBadgeNominationStatus;
  }): AdminBotBadgeNomination[];
  saveBadgeSuggestion(suggestion: AdminBotBadgeSuggestion): void;
  getBadgeSuggestion(suggestionId: string): AdminBotBadgeSuggestion | undefined;
  listBadgeSuggestions(params?: {
    suggestedBy?: string;
    status?: AdminBotBadgeSuggestionStatus;
  }): AdminBotBadgeSuggestion[];
  /** Removes one roster row. False when there was nothing to remove. */
  deleteLabMember(memberId: string): boolean;
  retiredMemberTarget(memberId: string): string | undefined;
  retireLabMember(memberId: string, survivorId: string, at: string): void;
  /**
   * Repoints every record that names one member at another, returning what moved per table.
   *
   * The store owns this rather than the service because the store is the only layer that knows
   * which tables carry a member id -- a merge that missed one would leave a reimbursement or a
   * consent row pointing at an id that no longer exists, which reads downstream as the person
   * never having been asked.
   */
  reassignMemberReferences(fromMemberId: string, toMemberId: string): Record<string, number>;
  /**
   * Deletes every record that names one member, returning what went per table.
   *
   * The delete-side counterpart to `reassignMemberReferences`, and a separate list on purpose: a
   * merge repoints a person's rows at whoever they turned out to be, so the tables it walks are
   * the ones whose rows still mean something under a new owner. A delete has no survivor, so it
   * also has to take the rows a merge deliberately leaves alone -- the notifications, feedback,
   * weekly updates and submission keys that belong to nobody once the member is gone.
   */
  purgeMemberReferences(memberId: string): Record<string, number>;
  /**
   * Re-keys one member under a new id everywhere the database names them, returning what changed
   * per `table.column`.
   *
   * Not `reassignMemberReferences` with a fresh row: that list is the rows a *merge* should move,
   * and it leaves papers, settings, requests and every JSON payload naming the old id alone. A
   * rename that did the same would detach the person from their own papers. Throws -- and changes
   * nothing -- if any row would collide with one already keyed on the new id.
   */
  renameMemberId(fromMemberId: string, toMemberId: string): Record<string, number>;
  // Returns the events actually inserted. A change already on record is ignored rather than
  // re-dated, so re-scanning cannot make an old move look like it just happened.
  recordCvChanges(events: AdminBotCvChangeEvent[]): AdminBotCvChangeEvent[];
  listCvChangesSince(sinceIso: string): AdminBotCvChangeEvent[];
  // Replaces a venue's index in one go. A rebuild is all-or-nothing: half an old conference mixed
  // with half a new one would rank against a corpus that never existed.
  replaceVenueIndex(
    venueId: string,
    papers: AdminBotVenuePaper[],
    indexedAt: string,
    model: string,
  ): void;
  listVenuePapers(venueId: string): readonly AdminBotVenuePaper[];
  listVenueIndexStatuses(): Omit<AdminBotVenueIndexStatus, "label">[];
  readonly externalSocials: Pick<
    import("../persistence/external-socials.js").ExternalSocials,
    "lookup" | "remember"
  >;
  savePaper(paper: AdminBotPaperRecord): void;
  getPaper(paperId: string): AdminBotPaperRecord | undefined;
  listPapers(page?: AdminBotListPage & { authorMemberId?: string }): AdminBotPaperRecord[];
  countPapers(filter?: { q?: string; authorMemberId?: string }): number;
  deletePaper(paperId: string): boolean;
  /** Changes on every paper write (api/version-etag.ts); without it /papers hashes its body. */
  paperVersion?(): string;
  /**
   * Database-kept change counters of the named tables (persistence/sqlite.row-versions.ts). A
   * store without it gets no read-model cache and builds every read, which is correct, only slower.
   */
  rowVersion?(tables: readonly RowVersionedTable[]): string;
  savePaperSlot(record: AdminBotPaperSlotRecord): void;
  /** One paper's slots, or every paper's when the id is omitted. */
  listPaperSlots(paperId?: string): AdminBotPaperSlotRecord[];
  /** First sighting wins: a stage that already closed keeps the mail that closed it. */
  savePaperflowEvidence(record: AdminBotPaperflowEvidenceRecord): void;
  deletePaperflowEvidence(paperId: string, stage: string): boolean;
  /** One paper's stage evidence, or every paper's when the id is omitted. */
  listPaperflowEvidence(paperId?: string): AdminBotPaperflowEvidenceRecord[];
  /** Messages the hourly mailbox pass refused to automate, newest first. */
  saveEmailReview(review: AdminBotEmailReviewItem): void;
  listEmailReviews(): AdminBotEmailReviewItem[];
  getEmailReview(messageId: string): AdminBotEmailReviewItem | undefined;
  /** Most recently settled decisions, newest first and capped by the caller. */
  listResolvedEmailReviews(limit: number): AdminBotResolvedEmailReviewItem[];
  /** Returns false when another administrator already settled this row. */
  resolveEmailReview(params: {
    messageId: string;
    resolution: AdminBotEmailReviewResolution["kind"];
    resolvedBy: string;
    resolvedAt: string;
  }): boolean;
  saveNudgeLedgerEntry(record: AdminBotNudgeLedgerRecord): void;
  /** The whole ledger, or one domain's slice. */
  listNudgeLedger(domain?: string): AdminBotNudgeLedgerRecord[];
  saveSocialDraft(record: AdminBotSocialDraftRecord): void;
  listSocialDrafts(paperId?: string, draftId?: string): AdminBotSocialDraftRecord[];
  saveSocialConsent(record: AdminBotSocialConsentRecord): void;
  listSocialConsents(draftId?: string): AdminBotSocialConsentRecord[];
  saveConferenceAttendee(record: AdminBotConferenceAttendeeRecord): void;
  listConferenceAttendees(paperId?: string): AdminBotConferenceAttendeeRecord[];
  /** One row per member per conference: their own plan for the trip. See contracts/conference-trips.ts. */
  saveConferenceTrip(record: AdminBotConferenceTripRecord): void;
  listConferenceTrips(conferenceKey?: string): AdminBotConferenceTripRecord[];
  /** Withdrawing is deleting: not going is the absence of a row, never a stored value. */
  deleteConferenceTrip(conferenceKey: string, memberId: string): boolean;
  /** The Travel tab's location opt-in. No row means not sharing. See persistence/location-shares.ts. */
  saveLocationShare(record: AdminBotLocationShareRecord): void;
  getLocationShare(memberId: string): AdminBotLocationShareRecord | undefined;
  listLocationShares(): AdminBotLocationShareRecord[];
  /** Opting out: the row and the last fix go together. */
  deleteLocationShare(memberId: string): boolean;
  savePaperReimbursement(record: AdminBotPaperReimbursementRecord): void;
  listPaperReimbursements(paperId?: string): AdminBotPaperReimbursementRecord[];
  appendMemberLocation(entry: AdminBotMemberLocationEntry): void;
  /** Newest first. `limit` is a cap, not a page: nothing here needs to walk a member's whole history. */
  listMemberLocations(memberId: string, limit?: number): AdminBotMemberLocationEntry[];
  /** Every member's entries since a timestamp, so the admin view is one query rather than one per member. */
  listMemberLocationsSince(since: string, source?: string): AdminBotMemberLocationEntry[];
  saveWorkshopMatchRun(run: AdminBotWorkshopMatchRun): void;
  latestWorkshopMatchRun(): AdminBotWorkshopMatchRun | undefined;
  appendLoginEvent(event: AdminBotLoginEvent): void;
  appendTabVisit(visit: AdminBotTabVisit): void;
  /** Every tab opening at or after `since`, newest first. */
  listTabVisitsSince(since: string): AdminBotTabVisit[];
  /** Fills in where an already-appended sign-in came from. See the note on the persistence side. */
  attachLoginEventLocation(id: string, location: AdminBotLoginLocation): void;
  listLoginEvents(memberId: string, limit?: number): AdminBotLoginEvent[];
  listLoginEventsSince(since: string): AdminBotLoginEvent[];
  appendUpdateEvent(event: AdminBotUpdateEvent): void;
  listUpdateEventsByMember(memberId: string, limit?: number): AdminBotUpdateEvent[];
  listUpdateEventsBySlot(slotId: string, limit?: number): AdminBotUpdateEvent[];
  listUpdateEventsSince(since: string): AdminBotUpdateEvent[];
  listRecentUpdateEvents(limit: number): AdminBotUpdateEvent[];
  listUpdateEventsForMemberRecord(memberId: string, limit: number): AdminBotUpdateEvent[];
  listUpdateEventsForPaper(paperId: string, limit: number): AdminBotUpdateEvent[];
  saveMeeting(meeting: AdminBotMeetingRecord): void;
  getMeeting(meetingId: string): AdminBotMeetingRecord | undefined;
  listMeetings(): AdminBotMeetingRecord[];
  /** Every meeting's head, unordered: the series index reads these instead of whole records. */
  listMeetingHeads(): AdminBotMeetingHead[];
  listMeetingsPage(options: {
    limit: number;
    before?: AdminBotMeetingCursor;
    minimumMinutes: number;
    /** Only meetings whose `meetingSeriesKey(topic)` is this. */
    seriesKey?: string;
  }): AdminBotMeetingRecord[];
  deleteMeeting(meetingId: string): boolean;
  /** Changes on every meeting write, like paperVersion. */
  meetingVersion?(): string;
  /** Meeting check-in links and check-ins. See persistence/meeting-checkins.ts. */
  saveMeetingCheckinLink(link: AdminBotMeetingCheckinLink): void;
  getMeetingCheckinLink(id: string): AdminBotMeetingCheckinLink | undefined;
  getMeetingCheckinLinkBySeries(seriesKey: string): AdminBotMeetingCheckinLink | undefined;
  /** False when `personKey` already checked in on that link that day. */
  insertMeetingCheckin(checkin: AdminBotMeetingCheckin, personKey: string): boolean;
  /** One day's check-ins, earliest first. */
  listMeetingCheckins(linkId: string, occurrenceDate: string): AdminBotMeetingCheckin[];
  getMeetingCheckin(id: string): AdminBotMeetingCheckin | undefined;
  listMeetingCheckinLinks(): AdminBotMeetingCheckinLink[];
  /** Every check-in on a link from `fromDate` (YYYY-MM-DD) on, oldest first. */
  listMeetingCheckinsSince(linkId: string, fromDate: string): AdminBotMeetingCheckin[];
  /** Attribute a check-in to a member; a duplicate of that member's own row is dropped. */
  mapMeetingCheckin(id: string, memberId: string): boolean;
  deleteMeetingCheckin(id: string): boolean;
  hasAttachedMeetingArtifact(fileId: string): boolean;
  recordMeetingArtifact(record: AdminBotMeetingArtifactRecord): void;
  /**
   * One row per thing the lab has told one person. Upsert by id, so a resend of the same nudge
   * replaces its own row rather than stacking a second copy of the same sentence.
   */
  saveMemberNotification(notification: AdminBotMemberNotification): void;
  /** Newest first, one member's own. There is no all-members read: nothing needs one. */
  listMemberNotifications(memberId: string): AdminBotMemberNotification[];
  /**
   * Every escalated nudge still outstanding, across the whole roster, oldest first.
   *
   * The one read that deliberately crosses member boundaries, and narrow on purpose: an escalation
   * is something the lab already decided to raise to the head professor, which is not the same as
   * her being able to read anyone's notification stream. `/notifications` stays strictly the
   * caller's own.
   */
  listEscalatedMemberNotifications(): AdminBotMemberNotification[];
  deleteMemberNotification(notificationId: string): boolean;
  saveLogisticsRequest(request: AdminBotLogisticsRequest): void;
  getLogisticsRequest(requestId: string): AdminBotLogisticsRequest | undefined;
  /** Every request, or one member's. Newest first; the service re-sorts by urgency on read. */
  listLogisticsRequests(memberId?: string): AdminBotLogisticsRequest[];
  deleteLogisticsRequest(requestId: string): boolean;
  saveOpenReviewCycle(cycle: AdminBotOpenReviewCycleRecord): void;
  listOpenReviewCycles(): AdminBotOpenReviewCycleRecord[];
  // Returns false when the milestone had already fired, which is how the caller
  // knows not to send.
  recordOpenReviewMilestone(milestone: AdminBotOpenReviewMilestoneRecord): boolean;
  listOpenReviewMilestones(venueId?: string): AdminBotOpenReviewMilestoneRecord[];
  getSettings(): AdminBotSettings | undefined;
  saveSettings(settings: AdminBotSettings): void;
  recordAudit(event: AdminBotAuditEvent): void;
  listAuditEvents(): AdminBotAuditEvent[];
  /** Events of one type at or after `fromIso`, oldest first, without reading the whole log. */
  listAuditEventsSince(type: string, fromIso: string): AdminBotAuditEvent[];
  pruneAuditEventsBefore(cutoffIso: string): number;
  getCredentialByEmail(email: string): AdminBotMemberCredential | undefined;
  getCredentialByMemberId(memberId: string): AdminBotMemberCredential | undefined;
  /** Member IDs with portal credentials, for the public unclaimed-roster picker. */
  listCredentialMemberIds(): string[];
  saveCredential(credential: AdminBotMemberCredential): void;
  changePasswordAndRevokeSessions(
    memberId: string,
    expectedPasswordHash: string,
    newPasswordHash: string,
    updatedAt: string,
  ): boolean;
  updateCredentialEmail(memberId: string, newEmail: string, updatedAt: string): void;
  changeMemberLoginEmail(
    memberId: string,
    newEmail: string,
    expectedPasswordHash: string,
    updatedAt: string,
  ): "changed" | "stale" | "taken";
  savePasswordReset(reset: AdminBotPasswordReset): void;
  getPasswordResetByTokenHash(tokenHash: string): AdminBotPasswordReset | undefined;
  markPasswordResetsUsedForMember(memberId: string, usedAt: string): void;
  consumePasswordResetAndRevokeSessions(
    tokenHash: string,
    newPasswordHash: string,
    usedAt: string,
  ): boolean;
  saveAccountRegistration(registration: AdminBotAccountRegistration): void;
  /** Insert a pending claim/signup only when no pending email or claim-member collision exists. */
  trySavePendingRegistration(registration: AdminBotAccountRegistration): boolean;
  getAccountRegistration(id: string): AdminBotAccountRegistration | undefined;
  listAccountRegistrations(status?: AdminBotRegistrationStatus): AdminBotAccountRegistration[];
  updateAccountRegistrationDecision(
    id: string,
    status: AdminBotRegistrationStatus,
    decidedBy: string,
    decidedAt: string,
  ): boolean;
  /** Approve one pending request and insert its credential/member in one database transaction. */
  tryApproveRegistration(
    id: string,
    decidedBy: string,
    decidedAt: string,
    preparedMember?: AdminBotLabMember,
  ): { ok: true; member_id: string } | { ok: false; reason: "not_pending" | "conflict" };
  getPendingRegistrationByEmail(email: string): AdminBotAccountRegistration | undefined;
  getPendingRegistrationByMemberId(memberId: string): AdminBotAccountRegistration | undefined;
  saveSession(session: AdminBotAuthSession): void;
  /** Prevent a stale verified password from minting a session after a concurrent password change. */
  saveSessionIfCredentialCurrent(
    session: AdminBotAuthSession,
    expectedPasswordHash: string,
  ): boolean;
  getSession(tokenHash: string): AdminBotAuthSession | undefined;
  touchSession(tokenHash: string, lastSeenAt: string): void;
  revokeSession(tokenHash: string, revokedAt: string): void;
  /** Also revokes the member's API tokens: every "sign them out everywhere" means tokens too. */
  revokeSessionsForMember(memberId: string, revokedAt: string): void;
  pruneSessionsBefore(cutoffIso: string): number;
  saveApiToken(token: AdminBotApiToken): void;
  getApiTokenByHash(tokenHash: string): AdminBotApiToken | undefined;
  getApiToken(id: string): AdminBotApiToken | undefined;
  listApiTokensForMember(memberId: string): AdminBotApiToken[];
  touchApiToken(id: string, usage: AdminBotApiTokenUsage): void;
  /** True when this call revoked it; false when it was missing or already revoked. */
  revokeApiToken(id: string, revokedAt: string, reason: string): boolean;
  /** How many live tokens were revoked. */
  revokeApiTokensForMember(memberId: string, revokedAt: string, reason: string): number;
  /** Upserts one author's account of one week on one paper. Re-saving the same week replaces. */
  savePaperWeeklyUpdate(update: AdminBotPaperWeeklyUpdate): void;
  listPaperWeeklyUpdates(params?: {
    paperId?: string;
    memberId?: string;
    weekStart?: string;
  }): AdminBotPaperWeeklyUpdate[];
  /** Upserts one member's verdict on one surface. Re-rating replaces; see contracts/feedback.ts. */
  saveFeedback(entry: AdminBotFeedbackEntry): void;
  listFeedback(featureId?: string): AdminBotFeedbackEntry[];
  saveSlackConnectInvite(invite: AdminBotSlackConnectInvite): void;
  getSlackConnectInvite(email: string, channelId: string): AdminBotSlackConnectInvite | undefined;
  saveSlackChannelNamingRecord(record: AdminBotSlackChannelNamingRecord): void;
  getSlackChannelNamingRecord(channelId: string): AdminBotSlackChannelNamingRecord | undefined;
  listSlackChannelNamingRecords(): AdminBotSlackChannelNamingRecord[];
  deleteSlackChannelNamingRecord(channelId: string): boolean;
};

export type AdminBotListPage = { limit: number; offset: number; q?: string };

export type AdminBotLabMemberSummary = Omit<
  AdminBotLabMember,
  "onboarding" | "membership_history" | "field_provenance" | "access"
> & { onboarding?: { steps: Array<{ id: string; status: string }> } };

export type AdminBotLabMemberView = AdminBotLabMember & {
  assigned_badges?: AdminBotAssignedBadge[];
};

/**
 * One paper's line in the sweep: how much evidence is in, what is outstanding, and who owes it.
 *
 * Nothing here is stored. `provided_count`, `missing_slots` and `escalating` are all computed from
 * the slot rows on read -- storing them would create a second source of truth that drifts the
 * moment somebody writes a slot without going through this service.
 */
export type AdminBotPaperSlotOverviewRow = {
  paper_id: string;
  title: string;
  venue?: string;
  deadline?: string;
  current_step: string;
  provided_count: number;
  required_count: number;
  dormant: boolean;
  closed: boolean;
  missing_slots: AdminBotPaperSlot[];
  /** Which acceptance details the author still owes, once the venue said yes. */
  missing_acceptance_details: string[];
  /**
   * Who is travelling, counted.
   *
   * Carried on the overview rather than left to a per-paper read because the question an admin
   * asks is "who is going to EMNLP", which spans every accepted paper at once -- and answering it
   * by fetching one cycle per paper would be a request per row of a table. The attendee rows are
   * already loaded here to decide what to chase, so counting them is free.
   */
  attendance: {
    yes: number;
    no: number;
    unknown: number;
    /** Names of the people actually going, which is what a travel plan is made of. */
    going: string[];
  };
  /** Every artifact in, and every attending author square on expenses. Derived, never stored. */
  cycle_closed: boolean;
  escalating: boolean;
  first_author_member_id?: string;
  last_nudged_at?: string;
};

/**
 * One person's nudge, as the preview shows it and as the send would deliver it.
 *
 * Carries the composed message rather than a summary of it: the point of a manual send is that
 * somebody reads what is about to go out in their name, and a paraphrase would not be that.
 */
/**
 * One rung of the venue ladder as the paper card draws it.
 *
 * Read-only by construction: there is no write path for these, because the only thing that closes
 * one is the mail arriving. That is the point of returning them alongside the editable slots --
 * the card can show the whole cycle while making it obvious which half a person fills in and
 * which half fills itself in.
 */
export type AdminBotPaperflowStageView = {
  stage: AdminBotPaperflowStage;
  label: string;
  /** The PaperFlow node id, so the card and the chart can be read side by side. */
  node: string;
  state: "closed" | "waiting" | "upcoming";
  closed_at?: string;
  /** The bcc'd mail's subject, so a closed rung says what closed it. */
  closed_by_subject?: string;
  closed_by?: AdminBotPaperflowEvidenceRecord["recorded_by"];
};

/**
 * One paper's outstanding venue-cycle stage, as the preview shows it and as the send would mail it.
 *
 * `unroutable_reason` rather than omission: a paper with no lab member on the author list has
 * nobody to chase, and dropping it from the list would make it indistinguishable from a paper
 * with nothing outstanding -- which is exactly the paper an admin needs to see.
 */
export type AdminBotPaperflowStageNudge = {
  paper_id: string;
  title: string;
  stage: AdminBotPaperflowStage;
  stage_label: string;
  reason: string;
  deadline_bearing: boolean;
  venue?: string;
  recipient_member_id?: string;
  recipient_name?: string;
  /** Where in the author list the recipient sits, 0-based, so a surprising pick is visible. */
  recipient_author_index?: number;
  /** True when the configured priority member was taken ahead of an earlier author. */
  prioritized?: boolean;
  unroutable_reason?: string;
  last_nudged_at?: string;
  nudge_count: number;
  /** False when the cadence or a snooze says this one is not going out on this pass. */
  due: boolean;
  /**
   * True once this stage has been mailed PAPERFLOW_STAGE_NUDGE_CAP times without an answer. The
   * sweep stops mailing and reports it instead: past that point another identical mail is noise,
   * and the paper needs a person to ask in a different way.
   */
  exhausted?: boolean;
};

/** One likely duplicate pair, as the duplicate-check pass found it and what it did about it. */
export type AdminBotDuplicatePaperCandidate = {
  survivor_id: string;
  survivor_title: string;
  duplicate_id: string;
  duplicate_title: string;
  reason: LikelyDuplicateReason;
  member_id?: string;
  member_name?: string;
  status: "would_ask" | "asked" | "deferred" | "unroutable" | "failed";
  action_id?: string;
  detail?: string;
};

export type AdminBotNudgeBatch = {
  member_id: string;
  member_name: string;
  /** False when there is no Slack id on file, so the preview can say so before the send. */
  deliverable: boolean;
  item_count: number;
  paper_titles: string[];
  message: string;
};

export type AdminBotSlackChannelNamingEvent = {
  event_type: "channel_created" | "channel_rename";
  channel_id: string;
  channel_name: string;
  owner_user_id?: string;
  purpose?: string;
  topic?: string;
};

/**
 * A Slack Connect invite that has already been minted, so a re-send reuses it.
 *
 * Kept per address and channel: the same person invited to the onboarding channel and to a
 * project channel holds two different invitations.
 */
export type AdminBotSlackConnectInvite = {
  email: string;
  channel_id: string;
  url: string;
  created_at: string;
};

/**
 * How long a minted invite is handed out again before a fresh one is asked for.
 *
 * Slack's shared-invite links do not last forever, and a link that has gone stale is worse than no
 * link: the recipient clicks it, is told it is invalid, and has nothing to fall back on. Fourteen
 * days is comfortably inside Slack's own window while still being long enough that the ordinary
 * case -- an onboarding mail re-sent a day or two later after a correction -- reuses one link
 * rather than filling the channel with invitations.
 */
export const ADMINBOT_SLACK_CONNECT_INVITE_DAYS = 14;

export function adminBotSlackConnectInviteIsFresh(
  invite: Pick<AdminBotSlackConnectInvite, "created_at">,
  now: Date = new Date(),
): boolean {
  const created = Date.parse(invite.created_at);
  if (Number.isNaN(created)) {
    // An unreadable date is not evidence of freshness; mint a new one rather than hand out a link
    // nobody can date.
    return false;
  }
  const ageDays = (now.getTime() - created) / 86_400_000;
  return ageDays >= 0 && ageDays < ADMINBOT_SLACK_CONNECT_INVITE_DAYS;
}

export type AdminBotSlackChannelNamingRecord = {
  channel_id: string;
  latest_channel_name: string;
  owner_user_id?: string;
  expected_prefix: SlackChannelNamingPrefix;
  suggested_name: string;
  first_seen_at: string;
  last_seen_at: string;
  reminder_sent_at?: string;
  reminder_action_id?: string;
  /**
   * The rename proposal filed for this channel, once the reminder window has elapsed.
   *
   * Recorded for the same reason `reminder_action_id` is, and load-bearing in one more way: the
   * sweep is re-runnable on demand, and without this a second press would file a second rename
   * for a channel already waiting on the Actions tab.
   */
  rename_action_id?: string;
};

import type {
  AdminBotDelivery,
  AdminBotDeliveryFilter,
  AdminBotDeliveryRetryRun,
} from "../contracts/deliveries.js";
import {
  ADMINBOT_TAB_ID_MAX_LENGTH,
  summarizeTabVisits,
  type AdminBotTabVisit,
  type AdminBotTabVisitReport,
} from "../contracts/tab-visits.js";
import { createMemoryDeliveryLedger, type DeliveryLedger } from "../persistence/deliveries.js";
import { AdminBotMemoryStore } from "../persistence/memory.js";
import { ADMINBOT_ACTIVE_CHANNELS } from "../workflows/members/access-audit.js";
import {
  adminBotCityChannelMinimumMembers,
  buildCityChannelMessage,
  cityChannelPlan,
} from "../workflows/members/city-channels.js";
// The in-memory store implementation lives in store/memory.ts alongside store/sqlite.ts;
// re-exported so callers that import it from the service keep working.
import {
  adminBotGraduationConfirmLeadMonths,
  buildGraduationCeremonyMessage,
  buildGraduationConfirmMessage,
  buildGraduationTransitionMessage,
  graduationActions,
  graduationCeremony,
} from "../workflows/members/graduation.js";
import {
  hasAccessConsequences,
  memberTypeAccessDelta,
  type MemberTypeAccessDelta,
} from "../workflows/members/member-type-access.js";
import { reconcileMembershipHistory } from "../workflows/members/membership-history.js";
import {
  planRosterSync,
  rosterSyncRefusal,
  type RosterMemberTypeChange,
  type RosterSheetParse,
  type RosterSyncPlan,
} from "../workflows/members/roster-sync.js";
import {
  surfaceMembershipPlan,
  type AdminBotInviteSurface,
  type AdminBotSurfaceRemoval,
} from "../workflows/members/surface-membership.js";
import {
  adminBotThesisGradingDelayDays,
  adminBotThesisGuidanceLeadDays,
  buildThesisGradingMessage,
  buildThesisGuidanceMessage,
  thesisLedgerSubject,
  thesisMilestoneActions,
  thesisMilestones,
} from "../workflows/members/thesis-milestones.js";
import {
  beginDeliveryAttempt,
  finishDeliveryAttempt,
  resolveRetryDelaysSeconds,
  scheduleDeliveryRetry,
  type DeliveryAttemptResult,
  type DeliveryVerifier,
} from "./deliveries.js";
import { MEMBER_RENAME_RESERVED_IDS, MemberRenameBlockedError } from "./member-rename.js";

// Re-exported so callers that imported the store from the service keep working.
export { AdminBotMemoryStore };

/**
 * What a connector reports back about one proposal.
 *
 * `handled` answers "is this mine", and on its own it used to answer "did it happen" too. Those
 * came apart the moment a connector gained a delivery kill switch: the OpenReview bridge composes
 * and validates a reminder, deliberately does not post it, and had no way to say so except
 * `handled: true` -- which the service could only read as delivered, so an approved reminder that
 * never left the building was stored as `executed` and written into the audit trail as a delivery.
 *
 * `delivered: false` is that missing answer. It means the connector recognized the action and
 * declined to perform it, which the service records as a simulation rather than an execution --
 * the state that already existed for `dry_run` requests, and the one thing that must never be
 * confused with success. Omitting the field means delivered, so every connector that really does
 * the work keeps returning `{ handled: true }` unchanged.
 */
export type AdminBotExecutorOutcome = {
  handled: boolean;
  delivered?: boolean;
  /** Why it was not delivered, shown to whoever approved it. Only read when `delivered` is false. */
  reason?: string;
  /**
   * What the connector created, keyed by a name the action type defines.
   *
   * The point of it: when AdminBot performs the act, the lab does not have to go and check
   * afterwards that it happened -- the connector knows the URL it just created, and that is better
   * evidence than a member pasting one back in a week later. `social_media.post_publicly` reports
   * `x_post` and `linkedin_post`, which are the slots they fill.
   *
   * Free-form on purpose. The executor seam is connector-agnostic and knows nothing about paper
   * evidence; what each key means is the action type's business, and a connector that reports a
   * key nobody reads costs nothing.
   */
  artifacts?: Record<string, string>;
};

export type AdminBotActionExecutor = {
  execute(proposal: AdminBotStoredProposal): Promise<AdminBotExecutorOutcome>;
};

export type AdminBotServiceOptions = {
  deadlineDataset?: () => readonly unknown[];
  /**
   * The clock the Travel tab reads: which conferences are still upcoming and whether a location fix
   * is fresh. Injected so a test can stand on a fixed day; production omits it.
   */
  now?: () => Date;
  /**
   * GeoNames, for turning a member's browser position into a city (POST /profile/device-location)
   * and for drawing device cities the map's gazetteer does not know. Absent: the device control
   * records nothing and the map uses its gazetteer alone.
   */
  reverseGeocoder?: ReverseGeocoder;
  auditRetentionDays?: number;
  executor?: AdminBotActionExecutor;
  reviewSlackProfilePhoto?: (params: { slackUserId: string }) => Promise<{
    compliant: boolean;
    issues: string[];
    summary: string;
    photoUrl?: string;
    source?: "ai" | "heuristic";
  }>;
  polishSlackProfilePhoto?: (params: {
    slackUserId: string;
    instructions: string;
    iteration: number;
  }) => Promise<{ image_data_url: string; note?: string }>;
  /**
   * The mailbox authors are told to bcc so a venue-cycle stage closes itself. Absent means the
   * deployment has no bot mailbox configured, and the PaperFlow stage sweep declines to send:
   * a nudge whose whole payload is "bcc us at" is worse than silence without an address to name.
   */
  paperflowBotEmail?: string;
  /**
   * The pause between two DMs of a nudge campaign (workflows/nudges/campaign.ts). Defaults to
   * ADMINBOT_NUDGE_CAMPAIGN_PACE_MS; tests set 0.
   */
  nudgeCampaignPaceMs?: number;
  /**
   * A roster member who takes the venue cycle ahead of author order when they are on the paper.
   * Configuration rather than a name in a conditional, so the day it stops being true it is one
   * env var to unset rather than a code change.
   */
  paperflowPriorityMemberId?: string;
  /**
   * Paper links the PI cannot open (restricted or "request access" Overleaf projects, Drive
   * files that do not resolve), keyed by paper id. Only the sheet export can probe them, and it
   * runs as another Unix user, so it leaves a file next to the database and the persistence layer
   * reads it here; no reader, or a stale file, means no link nudges rather than wrong ones.
   */
  paperLinkProblems?: () => ReadonlyMap<string, readonly string[]>;
  /**
   * The lab's per-topic talk mega decks and QuickPointers docs, from ADMINBOT_TALK_MATERIALS_JSON.
   * Absent, the post-submission reminders still go out, worded without a link.
   */
  talkMaterials?: AdminBotTalkMaterialsConfig;
  /**
   * Asks Google whether a Drive file a paper points at is really there.
   *
   * Injected rather than imported, like every other outward-facing read: a deployment with no
   * Google account wired simply has no probe, and the verification pass then confirms nothing
   * rather than marking every link as broken. See contracts/drive-links.ts for why "I could not
   * tell" is a first-class answer.
   */
  driveProbe?: AdminBotDriveProbe;
  /**
   * Reads a member's 1:1 folder: its name and who it is shared with. Injected like the Drive probe;
   * unset, the 1:1 folder check cannot run and says so rather than passing every folder.
   */
  oneOnOneFolderReader?: OneOnOneFolderReader;
  /** How long after a profile save the 1:1 folder check runs for that member. Tests set it. */
  oneOnOneFolderCheckDelayMs?: number;
  /**
   * Asks arXiv and OpenReview about the public record of a paper.
   *
   * Injected like the Drive probe, and unset is the same answer: the slot goes unchecked. The
   * OpenReview one is anonymous by design and can only ever confirm -- see the probe itself.
   */
  arxivProbe?: AdminBotArtifactProbe;
  openReviewProbe?: AdminBotArtifactProbe;
  /**
   * The deck holding the working-groups slide, and a way to read it. Unset means the deployment
   * has not shared a deck with AdminBot: the routes answer 503 and profile saves schedule nothing.
   */
  slidesWorkingGroups?: SlidesWorkingGroupsSource;
  /**
   * Whether the per-group engagement policy (contracts/engagement.ts) acts or only previews.
   * Defaults to `ADMINBOT_ENGAGEMENT_ENFORCE=1` in the service environment; tests set it directly.
   * See `engagementEnforced`.
   */
  engagementEnforce?: boolean;
};

const DEFAULT_ACTION_POLICIES = {
  "slack.send_message": approvalPolicy("T3", ["admin"]),
  "slack.profile_photo_update": autoPolicy("T1"),
  // The reminder DM stays automatic: it is server-composed, tells one person their channel does
  // not match the policy, and asks them to fix it themselves.
  "slack.channel_naming_notify_owner": autoPolicy("T1"),
  // The rename does not. Renaming a channel somebody made is visible to everyone in it and reads
  // as a judgement about their work, which is the same reason `calendar.remove_attendees` sits at
  // T3 -- and unlike a calendar removal it cannot be undone quietly, because the old name is what
  // every link, bookmark and cross-post already points at. As an auto policy this was the one
  // action in the system that proposed and approved itself in the same tick.
  "slack.rename_channel": approvalPolicy("T3", ["admin"]),
  "calendar.create_tentative_hold": approvalPolicy("T2", ["admin"]),
  // Same tier as a tentative hold: it writes one all-day event to the shared calendar and invites
  // nobody, so it lands in the same place a hold does. It is still an approval rather than an auto
  // policy because the member's own name and date go somewhere the whole lab can read, and an
  // admin seeing that card is the last point at which somebody can catch a typo'd date or a person
  // who filled the field in without realising where it would appear.
  "calendar.create_birthday": approvalPolicy("T2", ["admin"]),
  "calendar.send_invite": approvalPolicy("T3", ["admin"]),
  "calendar.add_attendees": approvalPolicy("T3", ["admin"]),
  // Uninviting somebody is visible to them and reads as a judgement about whether they belong, so
  // it sits with the other T3 calendar writes behind an admin approval and never runs unattended.
  "calendar.remove_attendees": approvalPolicy("T3", ["admin"]),
  // Same tier as adding somebody to an event: it shows them every event on the lab's calendar, and
  // an admin says yes before that happens. The admin-driven onboarding paths approve it on the
  // click that started them; the weekly sweep leaves it in Pending Actions.
  "calendar.revoke_lab_calendar": approvalPolicy("T3", ["admin"]),
  // Every guest reads it, so the tier of any other calendar write. The hourly check-in pass approves
  // its own under a standing policy (service.meeting-checkin-calendar.ts).
  "calendar.set_checkin_note": approvalPolicy("T3", ["admin"]),
  "calendar.grant_lab_calendar": approvalPolicy("T3", ["admin"]),
  "calendar.reschedule": approvalPolicy("T3", ["admin"]),
  "calendar.cancel": approvalPolicy("T3", ["admin"]),
  "email.draft": approvalPolicy("T1", ["admin"]),
  "slack.collaborator_chat": approvalPolicy("T3", ["admin"]),
  "email.send": approvalPolicy("T3", ["admin"]),
  // The same tier as any outward mail. The reply routes approve it on the admin's own confirmed
  // click; nothing files one unattended.
  "email.reply": approvalPolicy("T3", ["admin"]),
  // T3 with the other outward mail, and deliberately not auto even though the recipient and the
  // copy are both computed rather than caller-supplied. Approving it is the moment somebody looks
  // at a joiner the spreadsheet produced and agrees they are real -- the sweep that files these
  // reads a sheet a typo can reach, and the mail it triggers also provisions a Slack invite and a
  // CS account request. Those are not things to undo.
  "reference.scan": approvalPolicy("T3", ["admin"]),
  "onboarding.send_guide": approvalPolicy("T3", ["admin"]),
  // Raises a member's access level and grants what it brings, so an admin approves it; the
  // approving admin is also who approves each step it runs.
  "lab_member.enroll": approvalPolicy("T3", ["admin"]),
  // The DCS roster is a derivative of the lab roster: a row is owed the moment somebody becomes a
  // full member or a major coauthor, and the decision that matters was the Member Type, which the
  // roster already gates. So the row is written directly -- by the admin save, the roster sync and
  // the backfill alike -- and keeps its proposal, auto-approval and audit rows as the record. The
  // cost is that a wrong Member Type reaches the sysadmin without a second look; the fix is the
  // roster, then deleting the row before the department acts on it (the undo plan says so).
  "dcs_roster.add_row": autoPolicy("T1"),
  // A placeholder/test account the Slack roster sync wants gone. T3 so it can never ride the auto
  // tier: the sync only proposes, and an admin approving it is the only way a record is deleted.
  "lab_member.remove": approvalPolicy("T3", ["admin"]),
  "lab_member.intake": approvalPolicy("T3", ["admin"]),
  "lab_member.offboard": approvalPolicy("T3", ["admin"]),
  // An admin approves every package before it reaches the finance office. The recipient comes
  // from settings and the forms from the service, but what the forms *say* rests on the model's
  // reading of receipts the member uploaded, and AdminBot's check is not finance approval. A mail
  // to the department under a member's name is outward and not undoable, so it waits, like every
  // other outward mail here (`calendar.send_invite`, `slack.send_message`).
  "reimbursement.submit": approvalPolicy("T3", ["admin"]),
  "social_media.post_publicly": approvalPolicy("T4", ["admin"], 2),
  "paper_publish.prepare": autoPolicy("T1"),
  "paper.overleaf_edit": approvalPolicy("T4", ["admin"], 2),
  "paper_publish.submit": approvalPolicy("T4", ["admin"], 2),
  "paper_publish.nudge_author": approvalPolicy("T3", ["admin"]),
  "paper_publish.escalate_to_pi": approvalPolicy("T3", ["admin"]),
  "join_form.classify": autoPolicy("T0"),
  // Auto-approved for the same reason member_nudge.send is: the only way to create one of these is
  // POST /logistics/requests/:id/signed, which is admin-gated, so the admin gate is the approval.
  // The recipient is never chosen by the caller either -- it is the address of the member who asked
  // for the signature, read off the roster. resolvePolicy only honors auto_allowed below T2.
  "logistics.send_signed_document": autoPolicy("T1"),
  // Auto (T1) on the same reasoning: the recipient is the head professor on file rather than an
  // address a caller chose, and the body is composed here from the open letter requests and the
  // clock. What is left for an approval to protect against is nothing -- and a deadline reminder
  // that waited in Pending actions would arrive after the letter was late, which is the one
  // failure this exists to prevent. resolvePolicy only honors auto_allowed below T2.
  "logistics.rec_letter_reminder": autoPolicy("T1"),
  // Auto (T1) for the same reasons: the recipient is the head professor on file, the body is
  // composed from the stored request, and a notice waiting in Pending actions would arrive after
  // the deadline it exists to beat. resolvePolicy only honors auto_allowed below T2.
  "logistics.urgent_signature_notice": autoPolicy("T1"),
  // Auto (T1) for the letter reminder's reasons: the recipient is the head professor on file and
  // the body is composed from the portal's own queues. A digest about overdue items that first
  // waited in Pending actions -- one of the queues it reports -- would defeat itself.
  "professor.escalation_digest": autoPolicy("T1"),
  // Auto (T1): the recipient is the requester's own address on the roster and the body is composed
  // from their own request, so no caller picks who it reaches or what it says. Gated by
  // ADMINBOT_REC_LETTER_OVERDUE_CONFIRM_ENABLED rather than by an approval queue.
  "logistics.rec_letter_overdue_check": autoPolicy("T1"),
  // Deliberately auto-approved, unlike every other outbound-message type (slack.send_message,
  // email.send, paper_publish.nudge_author are all T3/approval-required): creating this proposal
  // already requires a real admin session via POST /nudges/send (never reachable
  // through the shared service principal an agent chat authenticates as), so that admin gate is
  // the approval. resolvePolicy only honors auto_allowed below T2, hence T1 here.
  // Approval-required, deliberately, even though the sweep composes the whole payload and would
  // otherwise qualify for the same auto policy the nudges below carry. The approval *is* the
  // feature here: it is the only surface in this system that knows which human is acting, because
  // the channel checks the sender id the platform supplies rather than one a caller typed. An auto
  // policy would resolve the item the moment it was proposed and there would be nobody deciding.
  //
  // T3 for the tier and `admin` for the role, matching the other actions whose effect is a write
  // somebody else feels: attaching evidence closes a PaperFlow stage, and a closed stage stops the
  // chase silently -- the failure is a message that never gets sent. Restricting it to one person
  // is not done here (a role is not a person); it is the Slack account's allowFrom list, which is
  // what `isSlackApprovalAuthorizedSender` tests. See deploy/aurora/adminbot.env.example.
  "email_review.resolve": approvalPolicy("T3", ["admin"]),
  // The three reminder-reply actions run without an approval, and T1 because resolvePolicy only
  // honors auto_allowed below T2. Nothing a caller types reaches them: createProposal refuses the
  // types outright, and the only creator is the service's own keyed path for a reply that passed
  // safeAutoVerdict -- authenticated From on the member's roster address, the reminder's own
  // thread, not forwarded, a plain "done" for one open PaperFlow stage. The execute arms re-check
  // all of it rather than trusting the creator, the confirm may only mail the fixed receipt to the
  // roster address, and the undo only runs for the member. Everything else is email_review.resolve
  // above, which changes nothing until a named admin approves it.
  "reminder_reply.apply": autoPolicy("T1"),
  "reminder_reply.undo": autoPolicy("T1"),
  "reminder_reply.confirm": autoPolicy("T1"),
  // The duplicate-paper question runs end to end without an approver, for the same reason and on
  // the same bar as a reminder reply: createProposal refuses all three types, the ask is a fixed
  // template to a paper author's roster address, and the merge and close are created only from an
  // authenticated author's plain "same" / "different" on the ask's own thread, then re-checked in
  // the execute arm. T1 because resolvePolicy only honors auto_allowed below T2.
  "duplicate_check.ask": autoPolicy("T1"),
  "duplicate_check.merge": autoPolicy("T1"),
  "duplicate_check.close": autoPolicy("T1"),
  // A Slack reaction that settles one thing by itself runs with no approver, on the bar of a plain
  // email reply: only the reaction pass creates it (createProposal refuses the type), it counts
  // only the member's own reaction on the member's own DM, and what it writes is rebuilt in the
  // execute arm from the nudge it answers. Every other answer waits for an admin.
  "slack_reaction.apply": autoPolicy("T1"),
  "slack_reaction.review": approvalPolicy("T1", ["admin"]),
  "deadline.recommend": approvalPolicy("T1", ["recommender"]),
  "member_nudge.send": autoPolicy("T1"),
  // Auto-approved on the same reasoning as member_nudge.send, and T1 for the same mechanical
  // reason: resolvePolicy only honors auto_allowed below T2. The recipients and the entire text are
  // computed here from the notification log and the head-professor setting, so there is no
  // caller-supplied content or targeting for an approval gate to protect against. What makes it
  // safe is that nothing can create one of these except the sweep -- see escalateStaleNudges --
  // and an escalation that waited on an admin's approval would be a reminder nobody sent.
  "member_nudge.escalate": autoPolicy("T1"),
  // Auto-approved: it exists to land in the last hours before a deadline, when an approval queue
  // nobody is watching would hold it until it is useless. Nothing about it comes from a caller --
  // the recipients are the head-professor setting and the roster's matches for the paper's author
  // list, and the text is composed from the stored scores -- and each version alerts at most once
  // per reason. T1 for the mechanical reason: resolvePolicy only honors auto_allowed below T2.
  "paper_integrity.alert": autoPolicy("T1"),
  // Auto-approved: an hourly digest that waited on an approval would describe a sweep that has
  // already been superseded. The recipients are the operator-configured Slack ids, never a caller's
  // input, and the text is composed from stored scores. T1 for the same mechanical reason.
  "paper_integrity.report": autoPolicy("T1"),
  // Auto-approved: an introduction that waited on an admin would land after the conference. Nothing
  // comes from a caller -- the three recipients are Going attendees on the roster and the text is
  // composed from their stored themes and the deadline dataset -- and each member is introduced at
  // most once per conference. T1 for the mechanical reason: resolvePolicy only honors auto below T2.
  "slack.conference_intro": autoPolicy("T1"),
  // Auto-approved: a print reminder that sat in Pending actions would land after the deadline it
  // is about, and a print list that waited would reach the printer too late to print. Nothing comes
  // from a caller -- the recipients are lab authors of an accepted paper and the batch's printer on
  // the roster, the text is composed from the batch -- and each message goes at most once per
  // stage (reminders) or per distinct list (handoffs). T1 for the mechanical reason: resolvePolicy
  // only honors auto_allowed below T2.
  "poster_print.notify": autoPolicy("T1"),
  // Auto-approved: a note that acceptances came in is only useful while they are news. Nothing
  // comes from a caller -- the recipient is the head-professor setting or the configured admin
  // channel, the text is composed from the stored papers -- and each venue is announced once. It
  // sends no outreach itself; every draft it points at still goes out only when an admin sends it.
  "slack.outreach_ready": autoPolicy("T1"),
  // Auto-approved on the same reasoning, and narrower than sheet.update_cells (T2): the connector
  // refuses anything but single cells in the one score column, so it can fill that column and
  // nothing else. The sheet id comes from the environment and the values from stored scores.
  "paper_integrity.sheet_scores": autoPolicy("T1"),
  // Auto-approved on the same reasoning: the member and the channel are computed here from the
  // roster and the city threshold, so nothing about who goes where comes from a caller. T1 for the
  // mechanical reason -- resolvePolicy only honors auto_allowed below T2.
  "slack.invite_to_channel": autoPolicy("T1"),
  // T3, not T1 like an in-workspace invite: this one mails somebody outside the lab an invitation
  // they did not ask for, from the lab's workspace, so an admin says yes first.
  "slack.connect_invite": approvalPolicy("T3", ["admin"]),
  // Not auto-approved, unlike the invite above, and the asymmetry is the point. An unwanted invite
  // is noise somebody can leave; an unwanted removal takes a conversation away from someone who was
  // part of it, and they find out by noticing a room is gone. The sweep that drives this reads a
  // three-month-old settled date, so a wrong answer is silent until it has already happened -- an
  // admin sees the name before anyone is removed.
  "slack.remove_from_channel": approvalPolicy("T3", ["admin"]),
  // Auto, unlike the removal above, and bounded structurally rather than by policy: the connector
  // refuses any name that is not `proj-<alias>`, so the worst this can do is open a project channel
  // for a project that exists. Gating it on approval instead would stall every new project behind
  // somebody pressing a button, which is the opposite of what "or creating it" asked for.
  "slack.create_channel": autoPolicy("T1"),
  // Routine cycle reminders auto-send for the same reason member_nudge.send does: the
  // run route is admin-gated, the recipients are the venue's own committee groups, and
  // the cadence fires each milestone at most once.
  "openreview.nudge": autoPolicy("T1"),
  // Overdue warnings carry real social weight and go out under Zhijing's name, so they
  // wait in Pending actions for a human however the run was triggered. Approver roles are
  // privilege levels because that is the only thing the session can be checked against.
  "openreview.warning": approvalPolicy("T2", ["admin"]),
  // Publishing changes the lab's public deadline catalogue. One authenticated administrator
  // reviews the exact payload hash before the internal publication executor can project it.
  "deadline.publish": approvalPolicy("T2", ["admin"]),
  // Writing the member roster back to Google. The sheet is what the onboarding and nudge sweeps
  // read, and several people work in it directly, so an overwrite is felt by more than its author.
  // An administrator reviews the exact cells first, which is also the point at which a Member Type
  // or access edit made in the grid gets a second pair of eyes -- the poller has always refused to
  // let the sheet act as an authorization surface on its own.
  "sheet.update_cells": approvalPolicy("T2", ["admin"]),
  // Same tier as editing cells: the new row is read by the same sweeps. It cannot overwrite a row,
  // which is why it is not higher.
  "sheet.append_rows": approvalPolicy("T2", ["admin"]),
  // Same tier: it only ever follows a maintainer's member delete, and the payload pins each row to
  // the member id it must still carry, so a re-sorted tab cannot lose the wrong person.
  "sheet.delete_rows": approvalPolicy("T2", ["admin"]),
  // Same tier as the roster sheet: a shared document several people present from, written in
  // place. The weekly run and the profile-save trigger only ever propose; an admin signs the
  // exact requests after looking at the before/after preview.
  "slides.sync_working_groups": approvalPolicy("T2", ["admin"]),
  // Same tier as the check-in note: a write to a member's confidential document. The 1:1 folder
  // check approves it under a standing policy, so the tier is what an ad hoc rename would need.
  "drive.rename_folder": approvalPolicy("T3", ["admin"]),
} as const satisfies Record<AdminBotActionType, AdminBotActionPolicy>;

const ADMIN_ACCESS: AdminBotAccessGrant[] = [
  { service: "slack", access: "admin", scope: "lab workspace" },
  { service: "google_drive", access: "admin", scope: "lab drive" },
  { service: "overleaf", access: "admin", scope: "lab projects" },
  { service: "calendar", access: "admin", scope: "lab calendars" },
  { service: "github", access: "admin", scope: "lab org" },
  { service: "paper_pipeline", access: "admin", scope: "all records" },
];

const PRIVILEGE_ACCESS: Record<AdminBotPrivilegeLevel, AdminBotAccessGrant[]> = {
  external_collaborator: [
    { service: "slack", access: "view", scope: "shared channels" },
    { service: "google_drive", access: "view", scope: "shared paper folders" },
    { service: "overleaf", access: "view", scope: "explicitly shared projects" },
  ],
  trial: [
    { service: "slack", access: "comment", scope: "trial channels" },
    { service: "google_drive", access: "comment", scope: "trial and shared paper folders" },
    { service: "overleaf", access: "edit", scope: "assigned paper projects" },
    { service: "calendar", access: "view", scope: "lab events" },
  ],
  // Full members hold what `core_member` used to: the tier was retired and its lab-wide scopes
  // folded down here, so a member edits at lab scope rather than assigned-only scope. Governance
  // did not come with it — approvals and operator scopes are `admin` alone (AdminBotApproverRole).
  member: [
    { service: "slack", access: "comment", scope: "core channels" },
    { service: "google_drive", access: "edit", scope: "core lab folders" },
    { service: "overleaf", access: "edit", scope: "lab projects" },
    { service: "calendar", access: "edit", scope: "lab events" },
    { service: "github", access: "edit", scope: "lab repos" },
    { service: "paper_pipeline", access: "edit", scope: "paper records" },
  ],
  admin: ADMIN_ACCESS,
  // Same reach into the lab's tools; what sets a maintainer apart is governance on AdminBot itself.
  maintainer: ADMIN_ACCESS,
};

// How often the Slack sync re-stamps an unchanged `slack_tz`, so its date says "seen recently".
const SLACK_TZ_RESTAMP_MS = 7 * 86_400_000;

// How far back listLocationDrifts looks. Long enough that a member who moved a month ago and has
// not been asked yet still shows up; short enough that the query stays one index scan.
const LOCATION_DRIFT_WINDOW_MS = 90 * 24 * 60 * 60 * 1000;

// A calendar day, exactly. The publication range is a pair of days a person typed into two date
// inputs; anything looser would let "2026" through as a range and silently compare it as a string
// against "2026-05-01".
const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/u;

// What an admin may rename a member *to*. Narrower than the ids already on the roster on purpose:
// the id is spliced into URLs and matched as a JSON string by the rename sweep, so it stays plain.
// `mem_` ids from self-signup still pass, so a rename is never forced to be a "tidy" one.
const MEMBER_ID_PATTERN = /^(?=.{1,64}$)[a-z0-9]+(?:[-_][a-z0-9]+)*$/u;

const DEFAULT_SETTINGS = {
  paper_escalation_business_days: 3,
  // Ten minutes: long enough to drop test calls and accidental rejoins, short enough to keep a
  // genuinely quick stand-up. Admin-editable through /settings, so changing it needs no deploy.
  meeting_minimum_minutes: 10,
  cv_recency_window_months: 3,
} as const satisfies Omit<AdminBotSettings, "updated_at">;

const SLACK_CHANNEL_NAME_ALLOWED_PREFIXES = [
  "proj",
  "meeting",
  "group",
  "lab",
  "students",
  "etc",
] as const;
type SlackChannelNamingPrefix = (typeof SLACK_CHANNEL_NAME_ALLOWED_PREFIXES)[number];

const SLACK_CHANNEL_NAME_RE = /^(proj|meeting|group|lab|students|etc)-[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const SLACK_CHANNEL_NAMING_RENAME_AFTER_MS = 48 * 60 * 60 * 1000;

// Least-privilege baseline for a member created without an explicit tier.
const DEFAULT_MEMBER_PRIVILEGE_LEVEL: AdminBotPrivilegeLevel = "external_collaborator";

/**
 * How many sign-ins back the audience sweep looks for a place.
 *
 * Only the most recent located one decides anything -- `dailyLocationRows` takes the latest
 * observation at or before the day -- so this only has to be deep enough to find it past a run of
 * unlocated rows (a private IP, a provider timeout, or any login from before the stamp was turned
 * on). Two hundred covers months of daily sign-ins and still bounds the read.
 */
const ADMINBOT_LOCATION_LOGIN_SCAN = 200;

/**
 * What the three-way DM says.
 *
 * Addressed to the member, in front of the professor, rather than about them. It names what is
 * outstanding and how long it has been, because the professor has to be able to act on it without
 * asking AdminBot a follow-up question, and it says plainly that a reply here closes it -- the
 * point is the thing getting done, not a record of having asked.
 */
/** Whole days between an instant and now. Floored: nine and a half days is not yet ten. */
function daysBetween(fromIso: string, now: Date): number {
  const from = Date.parse(fromIso);
  if (!Number.isFinite(from)) {
    return 0;
  }
  return Math.floor((now.getTime() - from) / (24 * 60 * 60 * 1000));
}

/**
 * What the follow-up says.
 *
 * Names the steps rather than counting them: "two steps outstanding" is a number somebody has to go
 * look up, and the whole point of chasing is to make the next action obvious from the message. It
 * also says why the checklist is open, because a member who finished onboarding two years ago and
 * has just been promoted will otherwise read this as a bug.
 */
export function buildOnboardingChaseMessage(params: {
  openLabels: readonly string[];
  days: number;
  reason: AdminBotOnboardingCycleReason;
}): string {
  const opening =
    params.reason === "registration"
      ? `Your setup checklist has been open for ${params.days} days.`
      : `Your standing in the lab changed ${params.days} days ago, so a couple of setup steps are worth reading again.`;
  return [
    opening,
    "",
    ...params.openLabels.map((label) => `• ${label}`),
    "",
    "They are on Getting Set Up in the Control UI.",
  ].join("\n");
}

/**
 * The onboarding ladder's two Slack reminders.
 *
 * The second says it is the second. A follow-up that reads identically to the message three days
 * before it is how somebody learns the sender is not keeping track, and the point of naming it is
 * that the *next* thing that happens is a person -- which the second message says out loud, so the
 * escalation is never a surprise.
 *
 * Neither message asks for anything the welcome did not already ask for. It names the one action
 * that clears it (sign in), because a reminder that re-explains onboarding is a second onboarding
 * email nobody asked for.
 */
export function buildOnboardingFollowUpMessage(params: {
  step: "first_reminder" | "second_reminder";
  /**
   * Days since the onboarding email, when the trail records when it went out.
   *
   * Absent for the already-emailed backlog, whose sends predate the audit trail. The alternative
   * was to derive a number from `created_at`, which would have produced "your onboarding email
   * went out 400 days ago" -- the exact accusation renderEngagementReminder exists to avoid. A
   * sentence that does not claim a date is better than one that claims a wrong one.
   */
  days?: number;
}): string {
  if (params.step === "first_reminder") {
    return [
      params.days === undefined
        ? "Your onboarding email has gone out and the portal has not seen you yet."
        : `Your onboarding email went out ${params.days} days ago and the portal has not seen you yet.`,
      "",
      "Signing in once is all this needs — it is what unlocks your profile, your papers and the calendar.",
    ].join("\n");
  }
  return [
    params.days === undefined
      ? "Still nothing on your account since your onboarding email — this is the second reminder."
      : `Still nothing on your account ${params.days} days after your onboarding email — this is the second reminder.`,
    "",
    "Signing in once clears it. If something is in the way (no access, wrong address, wrong person), say so here and I will sort it out rather than keep asking.",
  ].join("\n");
}

/**
 * The standing reminder for an account nobody has ever opened: what the disengagement sweep sends
 * while `ADMINBOT_ENGAGEMENT_ENFORCE` is off. With it on, the group's policy template replaces it
 * (see renderEngagementReminder).
 *
 * Deliberately not the onboarding copy. This one goes to people whose welcome was months ago, and
 * a message saying "your onboarding email went out 90 days ago" reads as an accusation rather than
 * as an offer.
 */
export function buildDormantAccountMessage(): string {
  return [
    "Your AdminBot account is set up but has never been signed into.",
    "",
    "One sign-in is all it takes, and it is what puts your profile, papers and deadlines in front of you. If you cannot get in, reply here.",
  ].join("\n");
}

/**
 * Where on the Control UI each member-facing notification tab lives, mirroring `TAB_PATHS` in
 * ui/src/ui/navigation.ts for the tabs a reminder can point at. A tab missing here (onboarding,
 * which has no page of its own) just goes without a link rather than guessing one.
 */
const NUDGE_TAB_PATHS: Record<string, string> = {
  myWork: "/my-work",
  profile: "/profile",
  adminbotTimeAvailability: "/time-availability",
  adminbotPaperMentor: "/papermentor",
  adminbotCalendar: "/calendar",
  adminbotMeetings: "/meetings",
};

/** The Control UI page a notification's tab names, or nothing for a tab without one. */
export function nudgeTabUrl(controlUiUrl: string, tab: string | undefined): string | undefined {
  const path = tab ? NUDGE_TAB_PATHS[tab] : undefined;
  return path ? `${controlUiUrl.replace(/\/+$/u, "")}${path}` : undefined;
}

// How much of a reminder's own text is repeated under it in the escalation. Enough for an evidence
// nudge's papers and their gaps; past that the page it links to is the better place to read it.
const ESCALATION_DETAIL_MAX_LINES = 10;

/**
 * The reminder's text as it was sent, minus what the escalation already says: blank lines, a bare
 * portal link, and the title repeated. A title alone ("Evidence still missing on your paper") does
 * not say which paper or what is missing, and members asked ("what evidence").
 */
function escalationDetail(title: string, body: string | undefined): string[] {
  const lines = (body ?? "")
    .split("\n")
    .map((line) => line.trimEnd())
    .filter(
      (line) => line.trim() && !/^<[^>|]+(?:\|[^>]*)?>$/u.test(line.trim()) && line !== title,
    );
  if (lines.length > ESCALATION_DETAIL_MAX_LINES) {
    return [...lines.slice(0, ESCALATION_DETAIL_MAX_LINES), "…"];
  }
  return lines;
}

export function buildNudgeEscalationMessage(params: {
  memberName: string;
  /** What the member goes by ("Angelo" for "Xuanqiang Angelo Huang"); the first name otherwise. */
  preferredName?: string;
  professorName: string;
  /**
   * Each overdue reminder, with the page it is fixed on when there is one and the text it was sent
   * with, so the member can see what is actually missing.
   */
  outstanding: readonly (string | { title: string; url?: string; body?: string })[];
  days: number;
}): string {
  const first =
    params.preferredName?.trim().split(/\s+/u)[0] ||
    params.memberName.trim().split(/\s+/u)[0] ||
    params.memberName;
  const list = params.outstanding
    .map((entry) => {
      const { title, url, body } =
        typeof entry === "string" ? { title: entry, url: undefined, body: undefined } : entry;
      // The link goes on its own words rather than over the title, so a title that happens to
      // contain Slack markup cannot break it.
      const head = url ? `• ${title} — <${url}|open it>` : `• ${title}`;
      return [head, ...escalationDetail(title, body).map((line) => `    ${line}`)].join("\n");
    })
    .join("\n");
  return [
    // Says where it has gone rather than pretending the professor is reading this thread. They are
    // not in the DM any more -- it is on their page -- and a message claiming an audience that is
    // not here is the kind of small lie that makes the rest of the sentence untrustworthy.
    `Hi ${first} — these have been outstanding for ${params.days} days, so they are now on ${params.professorName}'s list:`,
    "",
    list,
    "",
    "If any of them are already done or no longer apply, say so here and I will close them out.",
  ].join("\n");
}

/** What a Member Type change did to one person's access, flattened for a summary and an audit row. */
export type AdminBotRosterSyncAccess = {
  lab_calendar: MemberTypeAccessDelta["lab_calendar"];
  group_meeting: MemberTypeAccessDelta["group_meeting"];
  portal: MemberTypeAccessDelta["portal"];
  /** Access-matrix item ids, not labels: this is read by machines and diffed across runs. */
  granted: string[];
  revoked: string[];
  slack_channels_to_remove: string[];
  /**
   * The record pins `collaborator_subgroup`, so the matrix rows did not follow the type change.
   * Not an error -- an explicit field outranks a spreadsheet column -- but worth a person's eye.
   */
  subgroup_pinned: boolean;
  /** Whether anything above actually moved, so a caller can filter the no-op majority. */
  consequential: boolean;
};

export type AdminBotRosterSyncApplied = RosterMemberTypeChange & {
  access: AdminBotRosterSyncAccess;
};

export type AdminBotRosterSyncProposal = {
  member_id: string;
  member_name: string;
  channel: string;
  proposal_id: string;
};

export type AdminBotRosterSyncResult = RosterSyncPlan & {
  applied: AdminBotRosterSyncApplied[];
  /** Changes the sync could not write, with the reason. Never silently dropped. */
  failed: { member_id: string; reason: string }[];
  proposals: AdminBotRosterSyncProposal[];
  roster_size: number;
  dry_run: boolean;
  /** Set when the size guard stopped the pass; nothing was applied. See rosterSyncRefusal. */
  refused?: string;
  synced_at: string;
};

/** What one OpenReview sync pass did, or in a dry run would do. */
export type OpenReviewPaperSyncReport = {
  dry_run: boolean;
  /** Reports read across every source. */
  evidence: number;
  /** Papers some report spoke for. */
  matched: number;
  applied: Array<{
    paper_id: string;
    title: string;
    status: string;
    venue: string;
    source: string;
    changes: OpenReviewFieldChange[];
    slots: string[];
  }>;
  /** Papers whose current observation was applied on an earlier pass. */
  unchanged: number;
  kept: Array<{ paper_id: string; reason: string }>;
  /** Snapshot or e-mail reports that matched no paper on file. */
  unmatched_submissions: number;
  /** PaperFlow stages a visible OpenReview reply closed (or, in a dry run, would close). */
  stages_closed: Array<{ paper_id: string; stage: string }>;
  /**
   * What the head professor was told (or, in a dry run, would be told) that she had not been told
   * before: upcoming author deadlines, reviews released, rejections, committee comments.
   */
  updates: Array<{ paper_id: string; line: string }>;
  /**
   * Papers this pass recorded as accepted that had no acceptance on file before (in a dry run,
   * would record). A paper whose author had already typed its acceptance in is not here;
   * `acceptancesToAnnounce` is what covers both.
   */
  newly_accepted: string[];
};

/** How long a recorded acceptance stays eligible for the outreach-ready note, retries included. */
const ACCEPTANCE_ANNOUNCE_DAYS = 14;

/** What `notifyOutreachReady` did, one entry per venue. */
export type OutreachReadyReport = {
  notified: Array<{ venue: string; papers: number; target: "channel" | "head_professor" }>;
  skipped: Array<{ venue: string; reason: string }>;
};

/** #help-rec-letter-request, where recommendation-letter requesters are added on submit. */
export const ADMINBOT_REC_LETTER_CHANNEL_ID = "C0BUBKRPS0Z";

/** Every stored table the Lab Projects list reads. Adding a source means adding it here. */
const LAB_PROJECT_TABLES = [
  "adminbot_papers",
  "adminbot_paper_slots",
  "adminbot_paper_social_drafts",
  "adminbot_paper_weekly_updates",
  "adminbot_help_requests",
  "adminbot_lab_members",
] as const satisfies readonly RowVersionedTable[];

// The dataset loader hands back the same array until its file changes, so the array itself is the
// version: each distinct one gets a number, and a replaced file reads as a new one.
const identityTokens = new WeakMap<object, number>();
let nextIdentityToken = 0;
function identityToken(value: object): number {
  let token = identityTokens.get(value);
  if (token === undefined) {
    token = nextIdentityToken++;
    identityTokens.set(value, token);
  }
  return token;
}

export class AdminBotService {
  private deliveryLedgerCache: DeliveryLedger | undefined;

  // The sqlite store keeps delivery records in its own table; any other store keeps them in memory.
  private get deliveries(): DeliveryLedger {
    this.deliveryLedgerCache ??=
      (this.store as { deliveryLedger?: () => DeliveryLedger }).deliveryLedger?.() ??
      createMemoryDeliveryLedger();
    return this.deliveryLedgerCache;
  }

  constructor(
    private readonly store: AdminBotServiceStore = new AdminBotMemoryStore(),
    private readonly options: AdminBotServiceOptions = {},
  ) {
    this.pruneRetainedAuditEvents();
    this.refreshStoredDeadlineMilestones();
    this.seedDefaultBadges();
  }

  private refreshStoredDeadlineMilestones(): void {
    const deadlines = this.deadlineReadModel(DEADLINE_VENUES);
    for (const member of this.store.listLabMembers()) {
      const milestones = reconcileDeadlineMilestones(member.milestones, deadlines);
      if (milestones === member.milestones) {
        continue;
      }
      const updated = { ...member, milestones };
      if (!milestones?.length) {
        delete updated.milestones;
      }
      this.store.saveLabMember(updated);
    }
  }

  private seedDefaultBadges(): void {
    const now = new Date().toISOString();
    for (const seed of adminBotDefaultBadgeDefinitions) {
      const existing = this.store.getBadgeDefinition(seed.id);
      if (existing) {
        if (
          seed.id === "community_building__media_impact" &&
          existing.name === seed.name &&
          existing.category === seed.category &&
          existing.description ===
            "Research was covered by press or cited in a policy or industry document."
        ) {
          this.store.saveBadgeDefinition({
            ...existing,
            description: seed.description,
            updated_at: now,
          });
        }
        if (
          seed.id === "team_contributor__infra_builder" &&
          !existing.tier &&
          existing.name === seed.name &&
          existing.category === seed.category &&
          existing.description === seed.description
        ) {
          this.store.saveBadgeDefinition({ ...existing, tier: "Good", updated_at: now });
        }
        continue;
      }
      const familyKey =
        seed.family_key ??
        this.findExistingBadgeFamilyKey(seed.category, seed.name) ??
        normalizeBadgeFamilyKey(seed.category, seed.name);
      this.store.saveBadgeDefinition({
        id: seed.id,
        category: seed.category,
        name: seed.name,
        description: seed.description,
        ...(seed.criteria_url ? { criteria_url: seed.criteria_url } : {}),
        ...(seed.tier ? { tier: seed.tier } : {}),
        family_key: familyKey,
        sort_order: seed.sort_order ?? 0,
        created_at: now,
        updated_at: now,
      });
    }
  }

  private findExistingBadgeFamilyKey(category: string, name: string): string | undefined {
    const needleCategory = category.trim().toLowerCase();
    const needleName = name.trim().toLowerCase();
    return this.store
      .listBadgeDefinitions()
      .find(
        (badge) =>
          badge.category.trim().toLowerCase() === needleCategory &&
          badge.name.trim().toLowerCase() === needleName,
      )?.family_key;
  }

  // One connector call may mutate an external service. The map key follows the external-effect
  // identity when one was supplied; action ids alone do not serialize two proposals carrying the
  // same idempotency key.
  private readonly executionsInFlight = new Map<
    string,
    Promise<AdminBotServiceResponse<AdminBotExecutionResult>>
  >();
  createProposal(
    proposal: AdminBotActionProposal,
  ): AdminBotServiceResponse<AdminBotStoredProposal> {
    // Checked before anything reads the policy table: an unknown type has no policy, and failing
    // here is a 400 that names the problem rather than a 500 from a missing table entry.
    if (!(adminBotActionTypes as readonly string[]).includes(proposal.type)) {
      return serviceError(400, "unsupported action type");
    }
    if (typeof proposal.summary !== "string" || !proposal.summary.trim()) {
      return serviceError(400, "summary is required");
    }
    if (proposal.type.startsWith("reminder_reply.")) {
      // These run with no approver, so nobody may file one: not a tool call, not the HTTP API, not
      // another sweep. The service makes them itself, from a reply it checked, through
      // createKeyedInternalProposal.
      return serviceError(403, "reminder_reply actions are created only by AdminBot from a reply");
    }
    if (proposal.type.startsWith("duplicate_check.")) {
      // The same rule: the ask goes out from askDuplicatePaperCheck, and the merge and close only
      // from a reply that answerDuplicateCheck checked.
      return serviceError(403, "duplicate_check actions are created only by AdminBot");
    }
    if (proposal.type.startsWith("slack_reaction.")) {
      // Only the reaction pass files these, from a reaction it read on the member's own DM.
      return serviceError(
        403,
        "slack_reaction actions are created only by AdminBot from a reaction",
      );
    }
    const blocked = this.slackInviteBlock(proposal);
    if (blocked) {
      // Refused rather than proposed: T1 auto-approves, so a proposal here is an execution, and an
      // execution into a channel Slack has already refused is one more failure and nothing else.
      // Every caller already treats a refused proposal as a skip, which is what this is.
      return serviceError(409, blocked);
    }
    if (proposal.type === "slack.invite_to_channel") {
      // Every channel sweep re-files the invites it still thinks are owed, and a failed invite stays
      // approved, so each run used to add another copy of the same effect. The outstanding one is
      // handed back instead; callers execute it as they would have executed the copy.
      const outstanding = this.outstandingProposalLike(proposal);
      if (outstanding) {
        return { ok: true, status: 200, payload: outstanding };
      }
    }
    const stored = this.prepareProposal(proposal);
    this.store.saveProposal(stored);
    this.auditProposalCreation(stored);
    return { ok: true, status: 200, payload: stored };
  }

  /**
   * A proposal of the same type and exact payload that is still waiting to run: pending approval,
   * or approved with no successful execution yet. Executed and rejected ones are settled, so they
   * never stand in for a new proposal.
   */
  private outstandingProposalLike(
    proposal: AdminBotActionProposal,
  ): AdminBotStoredProposal | undefined {
    const hash = payloadHash(proposal.proposed_payload);
    return this.store.listProposalsByType(proposal.type).find(
      (stored) =>
        (stored.status === "pending" || stored.status === "approved") &&
        // Proposals filed before every action carried a payload (Aug-Sep 2026) have none to
        // compare, so none can be "the same". Hashing that absence threw inside this find, and one
        // such approved invite left every channel sweep that filed a new invite with a 500.
        stored.proposed_payload !== undefined &&
        payloadHash(stored.proposed_payload) === hash,
    );
  }

  /**
   * Why a Slack invite should not be tried again yet, or undefined when it may be.
   *
   * See service.automation-health.ts: a missing or closed channel pauses every invite into it for a
   * day, and a person the bot cannot add (a guest, another workspace) is left for a manual invite
   * for a month. The admin hears about both once, from the automation health check.
   */
  private slackInviteBlock(proposal: {
    type: string;
    proposed_payload?: unknown;
  }): string | undefined {
    if (proposal.type !== "slack.invite_to_channel") {
      return undefined;
    }
    const payload = proposal.proposed_payload as Record<string, unknown> | undefined;
    if (typeof payload?.channel !== "string" || typeof payload.user_id !== "string") {
      return undefined;
    }
    const paused = activenessInviteBlock(this.store, payload.channel, payload.user_id);
    if (paused) {
      return paused;
    }
    const block = slackInviteBlockFor(
      slackInviteBlocks(this.store.listAuditEvents(), (id) => this.failedInviteProposal(id)),
      payload.channel,
      payload.user_id,
    );
    if (!block) {
      return undefined;
    }
    return block.scope === "channel"
      ? `invites into #${block.channel} are paused after Slack refused one (${block.reason}) at ${block.since}`
      : `${block.user_id} needs a manual invite to #${block.channel} (${block.reason})`;
  }

  // Invite payloads do not change once proposed, and a sweep asks about the same few hundred
  // failures once per invite it considers; remembered so that is a map read, not a query.
  /** Heavy multi-table GET bodies, kept until a source table changes (kernel/read-model-memo.ts). */
  private readonly readModels = new ReadModelMemo();

  private readonly failedInviteProposals = new Map<string, AdminBotStoredProposal | undefined>();
  // The checks whose newest recorded OpenReview login was refused; read from the audit trail on
  // first use, then kept here so each sweep does not rescan it. See recordOpenReviewLogin.
  private openReviewLoginRejected: Set<string> | undefined;
  private failedInviteProposal(id: string): AdminBotStoredProposal | undefined {
    if (!this.failedInviteProposals.has(id)) {
      this.failedInviteProposals.set(id, this.store.getProposal(id));
    }
    return this.failedInviteProposals.get(id);
  }

  /**
   * What service.birthday.ts and service.camera-ready.ts need to propose or withdraw a lab
   * calendar event. Both only file proposals; an admin approves every calendar write.
   */
  private get calendarProposalDeps() {
    return {
      store: this.store,
      removePending: (id: string, request: { note: string }) => this.removePending(id, request),
      createProposal: (proposal: AdminBotActionProposal) => this.createProposal(proposal),
    };
  }

  /**
   * Every member's research themes, inferred from what they wrote about their own work.
   *
   * A read, never a write. The classification is drawn from free text people filled in for another
   * purpose, so it is a suggestion for a human to accept or correct -- the same rule the location
   * timeline follows, for the same reason. Each row carries the evidence that produced it, so a
   * wrong theme is a bad pattern somebody can point at rather than an opinion to argue with.
   *
   * Members whose profile says nothing matching are returned with an empty `themes` rather than
   * omitted: "nobody has classified this person" and "this person's interests are outside the six
   * themes" look identical in a filtered list, and only one of them is a gap worth chasing.
   */
  listMemberResearchThemes(): AdminBotServiceResponse<{
    members: Array<{ member_id: string; name: string; themes: ThemeMatch[] }>;
  }> {
    // Full members and major coauthors only. The themes exist to fill the Wednesday meetings, and
    // classifying an interviewee or a mailing-list address produces a row nobody can act on.
    const members = this.store
      .listLabMembers()
      .filter(isThemeMeetingEligible)
      .map((member) => ({
        member_id: member.id,
        name: member.name,
        themes: classifyMemberThemes(member),
      }));
    return { ok: true, status: 200, payload: { members } };
  }

  /**
   * Invite each eligible member to the Wednesday meeting for every theme their work places them in.
   *
   * One proposal per meeting rather than per member: an admin approving "add 9 people to Theme:
   * Multi-Agent" is reading one decision, where nine cards for the same event is nine chances to
   * approve eight of them.
   *
   * Members already on an event are dropped before the proposal is built, so a sweep that runs
   * weekly proposes nothing once the roster has settled. That is the same discipline the location
   * timeline follows -- a sweep should be quiet when nothing changed -- and it is what makes this
   * safe to schedule rather than run by hand.
   *
   * `meetings` is passed in rather than read here: the events live on Google, the service does not
   * reach out, and the caller that already lists Wednesday's calendar is the one that has them.
   */
  /**
   * Refresh a standing local event's guest list from where people actually are.
   *
   * The Zurich lunch: a weekly event whose audience is "whoever is in Zurich", which nobody keeps
   * accurate by hand. The decision itself is `localEventAudience` -- either a login IP in the city
   * or a Slack zone of the city's puts somebody on, and only a *fresh* observation elsewhere takes
   * them off, so a quiet fortnight never reads as a departure.
   *
   * Same division of labour as sweepResearchThemeInvites, for the same reason: the event lives on
   * Google and the service does not reach out, so the caller passes the guest list it can already
   * see and names nobody. Everything about who belongs is decided here from the roster.
   *
   * Files proposals; sends nothing. Both calendar attendee actions are T3 admin-approval and
   * `calendar.remove_attendees` is documented as never running unattended -- uninviting somebody
   * reads as a judgement about whether they belong, and that stays a human's call. A settled week
   * proposes nothing at all, which is what makes this safe to schedule.
   */
  /**
   * The two signals this sweep is allowed to read, as one history the daily log can walk.
   *
   * Deliberately not `listMemberLocations` whole. That timeline also carries `self_reported` and
   * `slack_profile` -- a member's own typed answer about where they live -- and the audience is
   * specified as IP plus Slack zone, so a stale "Zurich" left in a profile from two years ago must
   * not put somebody on a lunch invite.
   *
   * The place half comes from login events rather than from a `login_ip` observation, because
   * nothing writes one: `recordMemberLocation` is only ever called for the three self- and
   * Slack-sourced kinds, and `observationFor` would in any case reduce an IP to its country. The
   * login row is where the city actually is (`AdminBotLoginLocation.city`, from the provider), so
   * it is read directly and shaped into an entry here.
   *
   * The zone half is the `slack_timezone` observations, which is the signal that keeps arriving
   * for somebody who never signs in -- exactly the gap the IP half cannot cover.
   *
   * `dailyLocationRows` splits what it is given by dimension: entries with a place feed the
   * location column, entries with a timezone feed the zone column. These two sets are disjoint by
   * construction, so each column sees one source and neither can vouch for the other's freshness.
   */
  private locationSignalsFor(memberId: string): AdminBotMemberLocationEntry[] {
    const fromLogins = this.store
      .listLoginEvents(memberId, ADMINBOT_LOCATION_LOGIN_SCAN)
      .filter((event) => event.city || event.country)
      .map((event) => ({
        id: `loc_login_${event.id}`,
        member_id: memberId,
        observed_at: event.at,
        source: "login_ip" as const,
        raw: event.city ?? event.country ?? "",
        ...(event.city ? { place_label: event.city } : {}),
        ...(event.country ? { country: event.country } : {}),
      }));
    // The provider's own zone is deliberately dropped. It is an inference from the same IP that
    // already gave the city, so counting it as a second signal would let one observation agree
    // with itself -- and the zone the audience is specified against is the one Slack reports.
    const fromSlack = this.store
      .listMemberLocations(memberId)
      .filter((entry) => entry.source === "slack_timezone" && entry.timezone);
    return [...fromLogins, ...fromSlack];
  }

  sweepLocalEventAudience(
    params: {
      eventId: string;
      calendarId: string;
      /** Gazetteer label. "Zurich". */
      city: string;
      /** The city's IANA zone. "Europe/Zurich". */
      zone: string;
      /** The event's current guest list, as Google reports it. */
      attendees: readonly string[];
      /** The day to answer for; defaults to today, UTC. */
      day?: string;
    },
    actor: string,
  ): AdminBotServiceResponse<LocalEventAudience & { proposals: string[] }> {
    if (!params.eventId.trim()) {
      return serviceError(400, "eventId is required");
    }
    if (!params.city.trim() || !params.zone.trim()) {
      return serviceError(400, "city and zone are required");
    }
    const day = (params.day || new Date().toISOString()).slice(0, 10);
    const audience = localEventAudience({
      // Local lunches include alumni and acquaintances, unlike mandatory lab meetings.
      members: this.store.listLabMembers(),
      historyFor: (memberId) => this.locationSignalsFor(memberId),
      city: params.city,
      zone: params.zone,
      attendees: params.attendees,
      day,
    });
    // An invitation awaiting approval must not become a fresh card every morning.
    const proposeOnce = (proposal: AdminBotActionProposal) => {
      const previous = this.outstandingProposalLike(proposal);
      return previous
        ? { ok: true as const, status: 200, payload: previous }
        : this.createProposal(proposal);
    };
    const proposals: string[] = [];
    if (audience.add.length > 0) {
      const created = proposeOnce({
        type: "calendar.add_attendees",
        summary: `Add ${audience.add.length} to the ${params.city} event: ${audience.add
          .map((row) => row.name)
          .join(", ")}`,
        target: { service: "google", channel: "calendar", target: params.eventId },
        proposed_payload: {
          calendar_id: params.calendarId,
          event_id: params.eventId,
          attendees: audience.add.map((row) => row.email),
        },
        undo_plan: "Remove them again from the event, which is the sibling action.",
      });
      if (created.ok) {
        proposals.push(created.payload.id);
      }
    }
    if (audience.remove.length > 0) {
      const remaining = remainingAttendees(params.attendees, audience.remove);
      // The connector refuses an empty `remaining_attendees`, and is right to: an empty list is
      // what a failed read looks like, and "uninvite everybody" is never what this sweep means.
      // Caught here too so the run reports it rather than filing a proposal that cannot execute.
      if (remaining.length === 0) {
        return serviceError(
          409,
          "refusing to propose a removal that would empty the guest list -- check the attendee list passed in",
        );
      }
      const created = proposeOnce({
        type: "calendar.remove_attendees",
        summary: `Remove ${audience.remove.length} from the ${params.city} event: ${audience.remove
          .map((row) => `${row.name} (${row.reason})`)
          .join(", ")}`,
        target: { service: "google", channel: "calendar", target: params.eventId },
        proposed_payload: {
          calendar_id: params.calendarId,
          event_id: params.eventId,
          remaining_attendees: remaining,
          removed_attendees: audience.remove.map((row) => row.email),
        },
        undo_plan: "Re-add them to the event, which is the sibling action.",
      });
      if (created.ok) {
        proposals.push(created.payload.id);
      }
    }
    if (proposals.length > 0) {
      this.recordAudit({
        type: "calendar.local_audience_swept",
        actor,
        details: {
          event_id: params.eventId,
          city: params.city,
          day,
          added: audience.add.map((row) => row.member_id),
          removed: audience.remove.map((row) => row.member_id),
          held: audience.held.length,
        },
      });
    }
    return { ok: true, status: 200, payload: { ...audience, proposals } };
  }

  sweepResearchThemeInvites(
    params: {
      calendarId: string;
      /** Wednesday's events. Optional: with none, the run does the Slack half only. */
      meetings?: readonly (AdminBotThemedMeeting & { attendees?: readonly string[] })[];
    },
    actor: string,
  ): AdminBotServiceResponse<{
    invited: Array<{ event_id: string; theme: ResearchThemeId; attendees: string[] }>;
    joined: Array<{ channel: string; theme: ResearchThemeId; member_id: string }>;
    skipped: AdminBotMemberNudgeSkip[];
  }> {
    const skipped: AdminBotMemberNudgeSkip[] = [];
    const invited: Array<{ event_id: string; theme: ResearchThemeId; attendees: string[] }> = [];
    const joined: Array<{ channel: string; theme: ResearchThemeId; member_id: string }> = [];
    const members = this.store.listLabMembers();
    const eligible = members.filter(isThemeMeetingEligible);
    const ineligible =
      params.calendarId === resolveLabCalendar().id
        ? ineligibleCalendarEmails(members)
        : new Set<string>();

    for (const themeId of RESEARCH_THEME_IDS) {
      const matches = themeMeetings(themeId, params.meetings ?? []);
      if (matches.length === 0) {
        continue;
      }
      if (matches.length > 1) {
        // Two events answering to one theme is a calendar to look at, not something to resolve by
        // picking the first -- the lab has two "Theme: Causal LLM" entries in the same hour today.
        skipped.push({
          member_id: themeId,
          reason: `matches ${matches.length} meetings: ${matches.map((m) => m.summary).join("; ")}`,
        });
        continue;
      }
      const meeting = matches[0] as AdminBotThemedMeeting & { attendees?: readonly string[] };
      const already = new Set((meeting.attendees ?? []).map((email) => email.trim().toLowerCase()));
      const attendees: string[] = [];
      for (const member of eligible) {
        if (!memberThemeIds(member).includes(themeId)) {
          continue;
        }
        const email = adminBotCalendarEmail(member);
        if (!email) {
          skipped.push({
            member_id: member.id,
            reason: "member has no usable calendar or contact email",
          });
          continue;
        }
        if (
          (isRestrictedCalendarEvent(meeting.event_id) &&
            ineligible.has(email.trim().toLowerCase())) ||
          memberAddresses(member).some((address) => already.has(address))
        ) {
          continue;
        }
        attendees.push(email);
      }
      if (attendees.length === 0) {
        continue;
      }
      const unique = [...new Set(attendees)].toSorted();
      const proposed = this.createProposal({
        type: "calendar.add_attendees",
        summary: `Add ${unique.length} to ${meeting.summary}`,
        target: { service: "calendar", channel: "calendar", target: meeting.event_id },
        proposed_payload: {
          calendar_id: params.calendarId,
          event_id: meeting.event_id,
          // Do not re-propose known ineligible guests; additions leave their removal to cleanup.
          attendees: [...new Set([...(meeting.attendees ?? []), ...unique])]
            .filter(
              (email) =>
                !isRestrictedCalendarEvent(meeting.event_id) ||
                !ineligible.has(email.trim().toLowerCase()),
            )
            .toSorted(),
        },
        rationale: "Members whose stated research interests place them in this theme.",
        undo_plan: "Remove the attendees with calendar.remove_attendees.",
      });
      if (!proposed.ok) {
        skipped.push({ member_id: themeId, reason: proposed.error.message });
        continue;
      }
      invited.push({ event_id: meeting.event_id, theme: themeId, attendees: unique });
    }

    // The Slack half, which is per-member and needs no calendar: a theme's channel is a fixed name
    // this service already knows, so somebody joins #meeting-mech-interp whether or not Wednesday's
    // events were passed in.
    for (const member of eligible) {
      const outcome = this.proposeThemeChannelInvites(member);
      joined.push(...outcome.joined);
      skipped.push(...outcome.skipped);
    }

    this.recordAudit({
      type: "research_theme_invites.swept",
      actor,
      details: {
        eligible: eligible.length,
        meetings: params.meetings?.length ?? 0,
        invited: invited.length,
        joined: joined.length,
        skipped: skipped.length,
      },
    });
    return { ok: true, status: 200, payload: { invited, joined, skipped } };
  }

  /**
   * Propose one member into the Slack channel for every theme their work places them in.
   *
   * Shared by the roster sweep and the profile-save hook, which is the whole reason it is a method:
   * the two have to agree about who belongs where, and the way they stop agreeing is by being
   * written twice.
   *
   * One proposal per person per channel, because that is the shape `slack.invite_to_channel` takes.
   * Nothing here reaches Slack; an admin approves, as with every other external effect.
   */
  private proposeThemeChannelInvites(member: AdminBotLabMember): {
    joined: Array<{ channel: string; theme: ResearchThemeId; member_id: string }>;
    skipped: AdminBotMemberNudgeSkip[];
  } {
    const joined: Array<{ channel: string; theme: ResearchThemeId; member_id: string }> = [];
    const skipped: AdminBotMemberNudgeSkip[] = [];
    const themes = new Set(memberThemeIds(member));
    if (themes.size === 0) {
      return { joined, skipped };
    }
    const slackUserId = member.slack_user_id?.trim();
    if (!slackUserId) {
      skipped.push({ member_id: member.id, reason: "member has no slack_user_id" });
      return { joined, skipped };
    }
    for (const theme of RESEARCH_THEMES) {
      if (!themes.has(theme.id)) {
        continue;
      }
      // What the directory sync last saw them in. Absence is not proof -- a private channel the bot
      // cannot see is invisible to it -- but for a public #meeting-xxx it is the right check, and it
      // is what keeps a weekly run from re-proposing the whole lab every time.
      const inChannel = (member.slack_channels ?? []).some(
        (name) => name.replace(/^#/u, "").toLowerCase() === theme.meetingChannel,
      );
      if (inChannel) {
        continue;
      }
      const proposed = this.createProposal({
        type: "slack.invite_to_channel",
        summary: `Add ${member.name} to #${theme.meetingChannel} (${theme.label})`,
        target: {
          service: "slack",
          channel: "slack",
          target: theme.meetingChannel,
          recipientMemberId: member.id,
        },
        proposed_payload: { channel: theme.meetingChannel, user_id: slackUserId },
        rationale: "Their stated research interests place them in this theme.",
        undo_plan: "Leave the channel, or have an admin remove the member from it.",
        // Keyed on the pairing, so the save hook and the weekly sweep proposing the same invite
        // collapse onto one card rather than two.
        idempotency_key: `theme-channel:${member.id}:${theme.meetingChannel}`,
      });
      if (!proposed.ok) {
        skipped.push({ member_id: member.id, reason: proposed.error.message });
        continue;
      }
      // `slack.invite_to_channel` is an auto policy (T1) for the reason its entry gives: the member
      // and the channel are both computed here from the roster, so nothing about who goes where
      // came from a caller. Auto-approved still means somebody has to run it, and this is the same
      // fire-and-forget contract the login geolocation uses -- a profile save must not wait on
      // Slack, and a Slack outage must not fail the save.
      void this.execute(proposed.payload.id, { dry_run: false }).catch(() => {
        // Nothing to do with a failure here: the proposal and its audit row stand, so an invite
        // that did not land is visible and re-runnable rather than lost.
      });
      joined.push({ channel: theme.meetingChannel, theme: theme.id, member_id: member.id });
    }
    return { joined, skipped };
  }

  /**
   * A proposal the service files for itself, at most once per key, whatever became of the first.
   *
   * The key is enforced in storage (the same join deadline submissions use), so two mail passes
   * over one message at once, or a pass after the first was approved but not yet run, get the
   * existing proposal back with `created: false` and run nothing new.
   */
  private createKeyedInternalProposal(
    proposal: AdminBotActionProposal,
    scope: "reminder_reply" | "email_review" | "duplicate_check" | "slack_reaction",
    key: string,
  ): AdminBotServiceResponse<{ proposal: AdminBotStoredProposal; created: boolean }> {
    if (!(adminBotActionTypes as readonly string[]).includes(proposal.type)) {
      return serviceError(400, "unsupported action type");
    }
    if (typeof proposal.summary !== "string" || !proposal.summary.trim()) {
      return serviceError(400, "summary is required");
    }
    const saved = this.store.saveDeadlineProposalSubmission(
      this.prepareProposal(proposal),
      scope,
      key,
    );
    if (saved.created) {
      this.auditProposalCreation(saved.proposal);
    }
    return { ok: true, status: 200, payload: saved };
  }

  /**
   * Add somebody who has just asked for recommendation letters to #help-rec-letter-request.
   *
   * That channel is where letter logistics get sorted out with whoever is writing them, and a
   * requester who is not in it never sees the questions. Same contract as the theme-channel invites
   * above: a T1 `slack.invite_to_channel` filed and fired without waiting, so the request is saved
   * whether or not Slack answers, and a failed invite stays on record as a re-runnable proposal.
   *
   * Keyed on the person and the channel, so a second request collapses onto the first invite rather
   * than filing another. Pinned by channel id, which survives a rename; ADMINBOT_REC_LETTER_CHANNEL_ID
   * overrides it. A member with no Slack user id (or an email sitting where one should be) is
   * skipped: there is nobody to invite.
   */
  private inviteToRecLetterChannel(member: AdminBotLabMember): void {
    const slackUserId = member.slack_user_id?.trim() ?? "";
    if (!/^[UW][A-Z0-9]{6,}$/u.test(slackUserId)) {
      return;
    }
    const channel =
      process.env.ADMINBOT_REC_LETTER_CHANNEL_ID?.trim() || ADMINBOT_REC_LETTER_CHANNEL_ID;
    const proposed = this.createProposal({
      type: "slack.invite_to_channel",
      summary: `Add ${member.name} to #help-rec-letter-request (they requested recommendation letters)`,
      target: {
        service: "slack",
        channel: "slack",
        target: channel,
        recipientMemberId: member.id,
      },
      proposed_payload: { channel, user_id: slackUserId },
      rationale: "They submitted a recommendation letter request in AdminBot.",
      undo_plan: "Leave the channel, or have an admin remove the member from it.",
      idempotency_key: `rec-letter-channel:${member.id}:${channel}`,
    });
    if (!proposed.ok || proposed.payload.status !== "approved") {
      return;
    }
    void this.execute(proposed.payload.id, { dry_run: false }).catch(() => {
      // The proposal and its audit row stand, so an invite that did not land is visible and
      // re-runnable rather than lost.
    });
  }

  private prepareProposal(proposal: AdminBotActionProposal): AdminBotStoredProposal {
    const now = new Date().toISOString();
    const policy = resolvePolicy(proposal);
    return {
      ...proposal,
      id: `act_${randomUUID()}`,
      risk_tier: policy.risk_tier,
      payload_hash: payloadHash({ ...proposal, risk_tier: policy.risk_tier }),
      status: policy.requires_approval ? "pending" : "approved",
      approval_requirement: {
        requires_approval: policy.requires_approval,
        approver_roles: policy.approver_roles,
        min_approvals: policy.min_approvals,
      },
      approvals: [],
      created_at: now,
      updated_at: now,
    };
  }

  private auditProposalCreation(proposal: AdminBotStoredProposal): void {
    this.recordAudit({
      type: "proposal.created",
      action_id: proposal.id,
      details: {
        action_type: proposal.type,
        risk_tier: proposal.risk_tier,
        status: proposal.status,
      },
    });
    if (!proposal.approval_requirement.requires_approval) {
      this.recordAudit({
        type: "proposal.auto_approved",
        action_id: proposal.id,
        details: { risk_tier: proposal.risk_tier },
      });
    }
  }

  listPending(
    limit?: number,
    offset?: number,
  ): AdminBotServiceResponse<{ proposals: AdminBotStoredProposal[] }> {
    return {
      ok: true,
      status: 200,
      payload: { proposals: this.store.listPending(limit, offset) },
    };
  }

  deadlineRecommendationDirectory(
    actor: string,
    query: import("../contracts/deadline-recommendations.js").DeadlineRecommendationQuery = {},
  ) {
    return recommendationDirectory({ service: this, store: this.store }, actor, query);
  }

  previewDeadlineRecommendation(actor: string, input: DeadlineRecommendationInput) {
    return previewRecommendation(
      { service: this, store: this.store },
      actor,
      input,
      this.deadlineReadModel(DEADLINE_VENUES),
    );
  }

  sendDeadlineRecommendation(actor: string, id: string, hash: string) {
    return sendRecommendation(
      { service: this, store: this.store },
      actor,
      id,
      hash,
      this.deadlineReadModel(DEADLINE_VENUES),
    );
  }

  /** Only the authenticated member route uses this path; visitors and tools still need review. */
  async submitMemberDeadlineProposal(
    input: DeadlineProposalInput,
    memberId: string,
    idempotencyKey: string,
    existingDeadlines: readonly unknown[] = [],
    targetDeadlineId?: string,
  ): Promise<AdminBotServiceResponse<DeadlineProposalView>> {
    const submitted = this.submitDeadlineProposal(
      input,
      memberId,
      idempotencyKey,
      existingDeadlines,
      undefined,
      targetDeadlineId,
      true,
    );
    // Pending corrections, old moderated submissions, and completed retries stay as they are.
    if (!submitted.ok || submitted.payload.status !== "approved") {
      return submitted;
    }
    const actionId = submitted.payload.action_id;
    const executed = await this.execute(actionId, {
      dry_run: false,
      idempotency_key: `deadline-publication:${actionId}`,
    });
    if (!executed.ok) {
      return executed;
    }
    return {
      ...submitted,
      payload: this.deadlineProposalViewForAction(this.store.getProposal(actionId)!)!,
    };
  }

  submitDeadlineProposal(
    input: DeadlineProposalInput,
    submitterMemberId: string,
    idempotencyKey: string,
    existingDeadlines: readonly unknown[] = [],
    submitterContact?: DeadlineSubmitterContact,
    targetDeadlineId?: string,
    authenticatedMember = false,
  ): AdminBotServiceResponse<DeadlineProposalView> {
    const memberId = submitterMemberId.trim();
    const key = idempotencyKey.trim();
    if (!memberId) {
      return serviceError(401, "member session required");
    }
    if (
      authenticatedMember &&
      (!this.store.getLabMember(memberId) || memberId.startsWith("visitor:deadline:"))
    ) {
      return serviceError(401, "member session required");
    }
    if (!key || key.length > 200) {
      return serviceError(400, "a valid idempotency key is required");
    }
    const validation = validateDeadlineProposalInput(input);
    if (!validation.ok) {
      return serviceError(400, firstDeadlineValidationError(validation.errors));
    }
    // New venues are archival unless the submitter unticked it; an explicit false is kept. A
    // correction of an existing venue has no checkbox and must not overwrite its status.
    const archivalDefault = targetDeadlineId
      ? undefined
      : defaultDeadlineArchival(validation.value);
    if (validation.value.archival === undefined && archivalDefault !== undefined) {
      validation.value.archival = archivalDefault;
    }
    const contact = validateDeadlineSubmitterContact(submitterContact);
    if (!contact.ok) {
      return serviceError(400, contact.error);
    }
    const replay = this.store
      .listProposalsByType("deadline.publish")
      .find((action) => action.idempotency_key === `deadline-submit:${memberId}:${key}`);
    if (replay) {
      const view = this.deadlineProposalViewForAction(replay);
      if (view) {
        return { ok: true, status: 200, payload: view };
      }
    }
    const stage = validation.value.stage;
    if (stage && targetDeadlineId && targetDeadlineId !== stage.venueId) {
      return serviceError(400, "Stage and venue targets do not match.");
    }
    const targetId = stage?.venueId ?? targetDeadlineId;
    const proposalId = `dlp_${randomUUID()}`;
    const target = targetId
      ? this.deadlineReadModel(existingDeadlines).find(
          (row) => deadlineBoardEntryId(row) === targetId,
        )
      : undefined;
    if (targetId && (!target || (!stage && memberId.startsWith("visitor:deadline:")))) {
      return serviceError(400, "a correction requires a member and an existing deadline");
    }
    if (stage) {
      const conflict = stageProposalConflict(stage, target as Record<string, unknown> | undefined);
      if (conflict) {
        return serviceError(409, conflict);
      }
    }
    const deadlineId = targetId || `community_${randomUUID()}`;
    const previousDeadline =
      target && !stage ? String((target as Record<string, unknown>).deadline_aoe) : undefined;
    const duplicateIds = this.findDeadlineDuplicates(validation.value, existingDeadlines, targetId);
    const action = this.prepareDeadlinePublication({
      proposalId,
      deadlineId,
      previousDeadline,
      revision: 1,
      submitterMemberId: memberId,
      ...(memberId.startsWith("visitor:deadline:") && Object.keys(contact.value).length
        ? { submitterContact: contact.value }
        : {}),
      duplicateIds,
      deadline: validation.value,
      createdByMemberId: memberId,
      idempotencyKey: `deadline-submit:${memberId}:${key}`,
    });
    // Adding deadlines is trusted for signed-in members. Changing an existing date still needs review.
    if (authenticatedMember && (!targetId || stage?.operation === "add")) {
      action.status = "approved";
      action.approval_requirement = {
        requires_approval: false,
        approver_roles: [],
        min_approvals: 0,
      };
    }
    const saved = this.store.saveDeadlineProposalSubmission(action, memberId, key);
    if (saved.created) {
      this.auditProposalCreation(saved.proposal);
      this.recordAudit({
        type: "deadline_proposal.submitted",
        action_id: saved.proposal.id,
        actor: memberId,
        details: { proposal_id: proposalId, duplicate_deadline_ids: duplicateIds },
      });
    }
    const view = this.deadlineProposalViewForAction(saved.proposal);
    return view
      ? { ok: true, status: saved.created ? 201 : 200, payload: view }
      : serviceError(500, "could not read deadline proposal");
  }

  listDeadlineProposals(
    submitterMemberId?: string,
  ): AdminBotServiceResponse<{ proposals: DeadlineProposalView[] }> {
    const proposals = this.deadlineProposalViews().filter(
      (proposal) =>
        submitterMemberId === undefined || proposal.submitter_member_id === submitterMemberId,
    );
    return { ok: true, status: 200, payload: { proposals } };
  }

  reviseDeadlineProposal(
    proposalId: string,
    input: DeadlineProposalInput,
    actorMemberId: string,
    existingDeadlines: readonly unknown[] = [],
  ): AdminBotServiceResponse<DeadlineProposalView> {
    const current = this.currentDeadlineProposalAction(proposalId);
    if (!current) {
      return serviceError(404, "deadline proposal not found");
    }
    const currentPayload = deadlinePayload(current);
    if (!currentPayload) {
      return serviceError(500, "deadline proposal payload is invalid");
    }
    const validation = validateDeadlineProposalInput(input);
    if (!validation.ok) {
      return serviceError(400, firstDeadlineValidationError(validation.errors));
    }
    if (JSON.stringify(validation.value.stage) !== JSON.stringify(currentPayload.deadline.stage)) {
      return serviceError(409, "A revision cannot change which stage the proposal targets.");
    }
    // A client that does not send the field keeps the choice made at submission.
    if (validation.value.archival === undefined && currentPayload.deadline.archival !== undefined) {
      validation.value.archival = currentPayload.deadline.archival;
    }
    const duplicateIds = this.findDeadlineDuplicates(
      validation.value,
      existingDeadlines,
      currentPayload.deadline_id,
    );
    const next = this.prepareDeadlinePublication({
      proposalId,
      deadlineId: currentPayload.deadline_id,
      previousDeadline:
        current.status === "executed" && currentPayload.previous_deadline_aoe
          ? (
              this.deadlineReadModel(existingDeadlines).find(
                (row) => deadlineBoardEntryId(row) === currentPayload.deadline_id,
              ) as Record<string, string> | undefined
            )?.deadline_aoe
          : currentPayload.previous_deadline_aoe,
      revision: currentPayload.revision + 1,
      submitterMemberId: currentPayload.submitter_member_id,
      ...(currentPayload.submitter_contact
        ? { submitterContact: currentPayload.submitter_contact }
        : {}),
      duplicateIds,
      deadline: validation.value,
      createdByMemberId: actorMemberId,
    });
    if (current.status === "pending" || current.status === "approved") {
      const replaced: AdminBotStoredProposal = {
        ...current,
        status: "rejected",
        updated_at: new Date().toISOString(),
      };
      this.store.replaceDeadlineProposalRevision(replaced, next);
    } else {
      this.store.saveProposal(next);
    }
    this.auditProposalCreation(next);
    this.recordAudit({
      type: "deadline_proposal.revised",
      action_id: next.id,
      actor: actorMemberId,
      details: {
        proposal_id: proposalId,
        revision: currentPayload.revision + 1,
        previous_action_id: current.id,
        duplicate_deadline_ids: duplicateIds,
      },
    });
    return { ok: true, status: 200, payload: this.deadlineProposalViewForAction(next)! };
  }

  rejectDeadlineProposal(
    proposalId: string,
    actorMemberId: string,
    note?: string,
  ): AdminBotServiceResponse<DeadlineProposalView> {
    const current = this.currentDeadlineProposalAction(proposalId);
    if (!current) {
      return serviceError(404, "deadline proposal not found");
    }
    const rejected = this.removePending(current.id, {
      actor: actorMemberId,
      ...(note ? { note } : {}),
    });
    if (!rejected.ok) {
      return rejected;
    }
    return {
      ok: true,
      status: 200,
      payload: this.deadlineProposalViewForAction(rejected.payload)!,
    };
  }

  async publishDeadlineProposal(
    proposalId: string,
    payloadHash_: string,
    approver: AdminBotApprovalRequest,
  ): Promise<AdminBotServiceResponse<DeadlineProposalView>> {
    const current = this.currentDeadlineProposalAction(proposalId);
    if (!current) {
      return serviceError(404, "deadline proposal not found");
    }
    const approved = this.approve(current.id, { ...approver, payload_hash: payloadHash_ });
    if (!approved.ok) {
      return approved;
    }
    const executed = await this.execute(current.id, {
      dry_run: false,
      idempotency_key: `deadline-publication:${current.id}`,
    });
    if (!executed.ok) {
      return executed;
    }
    const refreshed = this.store.getProposal(current.id);
    return refreshed
      ? { ok: true, status: 200, payload: this.deadlineProposalViewForAction(refreshed)! }
      : serviceError(500, "published deadline proposal could not be reloaded");
  }

  /**
   * The deadline board's data: the freshest dataset this deployment can read, plus the corrections
   * the lab has published on top of it.
   *
   * `deadlineDataset` re-reads and re-validates a file on every call so a re-collection lands
   * without a rebuild, and it throws on anything it does not recognise -- a missing file, an empty
   * `items`, a duplicate id, an impossible date (workflows/deadlines/runtime-dataset.ts). That
   * throw must not reach the caller. `GET /deadlines` is public and login-free and the
   * board ships no bundled copy of its own, so an exception here does not degrade the page -- it
   * empties it, for every visitor at once. Worse, the constructor reconciles every member's
   * milestones through this same path, so a bad file stopped the service from starting at all.
   *
   * `generated` is the dataset compiled into this build, which is what the route already hands us
   * and a valid read-only answer. Falling back to it costs freshness; failing costs the surface.
   * Warned once rather than per call: the cause is a file, and this runs once per member at boot.
   */
  deadlineReadModel(generated: readonly unknown[]): unknown[] {
    const dataset = this.deadlineDatasetOrSnapshot(generated);
    // Every member view, the travel tab and the meetups page read this, often several times a
    // request, and each build walked every paper. It is rebuilt when a paper or published deadline
    // changes, the dataset file is replaced, or the hour turns (camera-ready rows drop out once
    // their date has passed). The result is shared: callers must not edit it.
    const rows = this.store.rowVersion?.(["adminbot_papers", "adminbot_published_deadlines"]);
    return this.readModels.get(
      "deadline-read-model",
      rows === undefined
        ? undefined
        : `${rows}|${identityToken(dataset)}|${Math.floor(Date.now() / 3_600_000)}`,
      () =>
        // Venues only the lab's accepted papers know about (OpenReview's camera-ready form) are
        // added after the published corrections, so a curated or approved date always wins.
        withPaperCameraReadyDeadlines(
          mergePublishedDeadlines(dataset, this.store.listPublishedDeadlines()),
          this.store.listPapers(),
          new Date(),
        ),
    );
  }

  private deadlineDatasetOrSnapshot(generated: readonly unknown[]): readonly unknown[] {
    let dataset = generated;
    try {
      dataset = this.options.deadlineDataset?.() ?? generated;
    } catch (error) {
      if (!this.warnedDeadlineDatasetUnreadable) {
        this.warnedDeadlineDatasetUnreadable = true;
        console.warn(
          `[adminbot] deadline dataset unreadable, serving the compiled snapshot: ${String(error)}`,
        );
      }
    }
    return dataset;
  }

  /** Set once `deadlineDataset` has thrown, so the warning above is not repeated per member. */
  private warnedDeadlineDatasetUnreadable = false;

  private prepareDeadlinePublication(params: {
    proposalId: string;
    deadlineId: string;
    previousDeadline?: string;
    revision: number;
    submitterMemberId: string;
    submitterContact?: DeadlineSubmitterContact;
    duplicateIds: string[];
    deadline: DeadlineProposalInput;
    createdByMemberId: string;
    idempotencyKey?: string;
  }): AdminBotStoredProposal {
    const payload: DeadlinePublicationPayload = {
      ...(params.previousDeadline ? { previous_deadline_aoe: params.previousDeadline } : {}),
      proposal_id: params.proposalId,
      deadline_id: params.deadlineId,
      revision: params.revision,
      submitter_member_id: params.submitterMemberId,
      ...(params.submitterContact ? { submitter_contact: params.submitterContact } : {}),
      duplicate_deadline_ids: params.duplicateIds,
      deadline: params.deadline,
    };
    return this.prepareProposal({
      type: "deadline.publish",
      summary: `Publish ${params.deadline.name} deadline`,
      target: {
        proposal_id: params.proposalId,
        deadline_id: params.deadlineId,
        revision: params.revision,
        created_by_member_id: params.createdByMemberId,
      },
      evidence: [
        { source: "homepage", url: params.deadline.homepageUrl },
        ...(params.deadline.cfpUrl
          ? [{ source: "call for papers", url: params.deadline.cfpUrl }]
          : []),
        ...(params.deadline.openReviewUrl
          ? [{ source: "OpenReview", url: params.deadline.openReviewUrl }]
          : []),
      ],
      proposed_payload: payload,
      rationale: "Publish a submitted deadline.",
      undo_plan: "Publish a corrected revision; prior revisions remain in the audit history.",
      ...(params.idempotencyKey ? { idempotency_key: params.idempotencyKey } : {}),
    });
  }

  private deadlineProposalViews(): DeadlineProposalView[] {
    const actions = this.store.listProposalsByType("deadline.publish");
    const currentById = new Map<string, AdminBotStoredProposal>();
    for (const action of actions) {
      const payload = deadlinePayload(action);
      if (!payload) {
        continue;
      }
      const previous = currentById.get(payload.proposal_id);
      const previousPayload = previous ? deadlinePayload(previous) : undefined;
      if (!previousPayload || payload.revision > previousPayload.revision) {
        currentById.set(payload.proposal_id, action);
      }
    }
    return [...currentById.values()]
      .map((action) => this.deadlineProposalViewForAction(action))
      .filter((view): view is DeadlineProposalView => Boolean(view))
      .toSorted((left, right) => right.updated_at.localeCompare(left.updated_at));
  }

  private currentDeadlineProposalAction(proposalId: string): AdminBotStoredProposal | undefined {
    return this.store
      .listProposalsByType("deadline.publish")
      .filter((action) => deadlinePayload(action)?.proposal_id === proposalId)
      .toSorted(
        (left, right) =>
          (deadlinePayload(right)?.revision ?? 0) - (deadlinePayload(left)?.revision ?? 0),
      )[0];
  }

  private deadlineProposalViewForAction(
    current: AdminBotStoredProposal,
  ): DeadlineProposalView | undefined {
    const payload = deadlinePayload(current);
    if (!payload) {
      return undefined;
    }
    const revisions = this.store
      .listProposalsByType("deadline.publish")
      .filter((action) => deadlinePayload(action)?.proposal_id === payload.proposal_id)
      .map((action) => {
        const revisionPayload = deadlinePayload(action)!;
        return {
          revision: revisionPayload.revision,
          action_id: action.id,
          payload_hash: action.payload_hash,
          status: action.status,
          deadline: revisionPayload.deadline,
          created_at: action.created_at,
          created_by_member_id:
            typeof action.target?.created_by_member_id === "string"
              ? action.target.created_by_member_id
              : revisionPayload.submitter_member_id,
        };
      })
      .toSorted((left, right) => left.revision - right.revision);
    const publication = this.store
      .listPublishedDeadlines()
      .filter((record) => record.proposal_id === payload.proposal_id)
      .toSorted((left, right) => right.revision - left.revision)[0];
    const visitor = payload.submitter_member_id.startsWith("visitor:deadline:");
    const member = visitor ? undefined : this.store.getLabMember(payload.submitter_member_id);
    const email = visitor ? payload.submitter_contact?.email : member?.email;
    return {
      id: payload.proposal_id,
      deadline_id: payload.deadline_id,
      submitter_member_id: payload.submitter_member_id,
      submitter_name: visitor
        ? payload.submitter_contact?.name || "External visitor"
        : member?.name.trim() || "Lab member",
      ...(email ? { submitter_email: email } : {}),
      status: current.status === "executed" ? "published" : current.status,
      current_revision: payload.revision,
      action_id: current.id,
      payload_hash: current.payload_hash,
      ...(payload.previous_deadline_aoe
        ? { previous_deadline_aoe: payload.previous_deadline_aoe }
        : {}),
      duplicate_deadline_ids: payload.duplicate_deadline_ids,
      deadline: payload.deadline,
      revisions,
      created_at: revisions[0]?.created_at ?? current.created_at,
      updated_at: current.updated_at,
      ...(publication ? { published_at: publication.published_at } : {}),
    };
  }

  private findDeadlineDuplicates(
    input: DeadlineProposalInput,
    generated: readonly unknown[],
    excludeDeadlineId?: string,
  ): string[] {
    const key = deadlineProposalDuplicateKey(input);
    if (!key) {
      return [];
    }
    const ids = new Set<string>();
    for (const row of [...generated, ...this.deadlineReadModel([])]) {
      const candidate = deadlineInputFromBoardEntry(row);
      const id = deadlineBoardEntryId(row);
      if (
        id &&
        id !== excludeDeadlineId &&
        candidate &&
        deadlineProposalDuplicateKey(candidate) === key
      ) {
        ids.add(id);
      }
    }
    for (const action of this.store.listProposalsByType("deadline.publish")) {
      const payload = deadlinePayload(action);
      if (
        payload &&
        payload.deadline_id !== excludeDeadlineId &&
        deadlineProposalDuplicateKey(payload.deadline) === key
      ) {
        ids.add(payload.deadline_id);
      }
    }
    return [...ids].toSorted();
  }

  removePending(
    actionId: string,
    request: AdminBotRemovePendingRequest,
  ): AdminBotServiceResponse<AdminBotStoredProposal> {
    const proposal = this.store.getProposal(actionId);
    if (!proposal) {
      return serviceError(404, "proposal not found");
    }
    if (proposal.status !== "pending" && proposal.status !== "approved") {
      return serviceError(409, "only pending or approved unexecuted proposals can be removed");
    }
    proposal.status = "rejected";
    proposal.updated_at = new Date().toISOString();
    this.store.updateProposal(proposal);
    this.recordAudit({
      type: "proposal.removed",
      action_id: proposal.id,
      actor: request.actor,
      details: {
        action_type: proposal.type,
        risk_tier: proposal.risk_tier,
        ...(request.note ? { note: request.note } : {}),
      },
    });
    return { ok: true, status: 200, payload: proposal };
  }

  approve(
    actionId: string,
    request: AdminBotApprovalRequest,
  ): AdminBotServiceResponse<AdminBotStoredProposal> {
    const proposal = this.store.getProposal(actionId);
    if (!proposal) {
      return serviceError(404, "proposal not found");
    }
    if (proposal.status === "executed") {
      return serviceError(409, "proposal is already executed");
    }
    if (proposal.status === "rejected") {
      return serviceError(409, "proposal is removed");
    }
    if (request.payload_hash !== proposal.payload_hash) {
      return serviceError(409, "payload hash mismatch");
    }
    const requirement = proposal.approval_requirement;
    if (
      requirement.requires_approval &&
      !requirement.approver_roles.includes(request.approver_role)
    ) {
      return serviceError(403, `approver role not allowed: ${request.approver_role}`);
    }
    if (!hasApproval(proposal.approvals, request)) {
      proposal.approvals.push(request);
    }
    // Quorum counts distinct approvers, not rows: a two-person rule that the same person can
    // satisfy twice by varying the role or note is not a two-person rule.
    if (distinctApprovers(proposal.approvals) >= requirement.min_approvals) {
      proposal.status = "approved";
    }
    proposal.updated_at = new Date().toISOString();
    this.store.updateProposal(proposal);
    this.recordAudit({
      type: "approval.recorded",
      action_id: proposal.id,
      actor: request.approver_id ?? request.approver_role,
      details: {
        approver_role: request.approver_role,
        approvals_recorded: proposal.approvals.length,
        min_approvals: requirement.min_approvals,
        status: proposal.status,
      },
    });
    return { ok: true, status: 200, payload: proposal };
  }

  async execute(
    actionId: string,
    request: AdminBotExecutionRequest,
  ): Promise<AdminBotServiceResponse<AdminBotExecutionResult>> {
    if (request.dry_run !== false) {
      return await this.executeOnce(actionId, request);
    }
    const idempotencyKey = request.idempotency_key?.trim();
    const inFlightKey = idempotencyKey ? `idempotency:${idempotencyKey}` : `action:${actionId}`;
    const existing = this.executionsInFlight.get(inFlightKey);
    if (existing) {
      return await existing;
    }
    const claimedAt = new Date().toISOString();
    const staleBefore = new Date(Date.now() - 15 * 60 * 1000).toISOString();
    if (!this.store.claimExecution(inFlightKey, actionId, claimedAt, staleBefore)) {
      const replay = idempotencyKey
        ? this.store.getExecutionResultByIdempotencyKey(idempotencyKey)
        : this.store.getExecutionResult(actionId);
      return replay
        ? { ok: true, status: 200, payload: replay }
        : serviceError(409, "an execution with this idempotency key is already in progress");
    }
    const normalizedRequest = idempotencyKey
      ? { ...request, idempotency_key: idempotencyKey }
      : request;
    const pending = this.executeOnce(actionId, normalizedRequest).finally(() => {
      if (this.executionsInFlight.get(inFlightKey) === pending) {
        this.executionsInFlight.delete(inFlightKey);
      }
      this.store.releaseExecutionClaim(inFlightKey, actionId);
    });
    this.executionsInFlight.set(inFlightKey, pending);
    return await pending;
  }

  private async executeOnce(
    actionId: string,
    request: AdminBotExecutionRequest,
  ): Promise<AdminBotServiceResponse<AdminBotExecutionResult>> {
    const proposal = this.store.getProposal(actionId);
    if (!proposal) {
      return serviceError(404, "proposal not found");
    }
    const idempotencyKey = request.idempotency_key;
    if (idempotencyKey) {
      const replay = this.store.getExecutionResultByIdempotencyKey(idempotencyKey);
      if (replay) {
        this.recordAudit({
          type: "execution.idempotent_replay",
          action_id: actionId,
          details: { idempotency_key: idempotencyKey },
        });
        return { ok: true, status: 200, payload: replay };
      }
    }
    const existingResult = this.store.getExecutionResult(actionId);
    if (existingResult) {
      return { ok: true, status: 200, payload: existingResult };
    }
    if (proposal.status !== "approved") {
      return serviceError(409, "proposal is not approved");
    }
    const requirement = proposal.approval_requirement;
    // Re-check quorum at execution rather than trusting the stored status: the requirement is
    // the contract, and a proposal marked approved under a weaker one must not execute.
    if (
      requirement.requires_approval &&
      distinctApprovers(proposal.approvals) < requirement.min_approvals
    ) {
      return serviceError(409, "proposal does not have the required approvals");
    }
    if (!birthdayProposalStillCurrent(this.store, proposal)) {
      return serviceError(409, "birthday proposal no longer matches an eligible member");
    }
    const now = new Date().toISOString();
    const dryRun = request.dry_run !== false;
    const baseResult = {
      action_id: actionId,
      dry_run: dryRun,
      executed_at: now,
      ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {}),
    };
    if (dryRun) {
      const result: AdminBotExecutionResult = { ...baseResult, status: "simulated" };
      this.recordAudit({
        type: "execution.simulated",
        action_id: actionId,
        details: {
          action_type: proposal.type,
          risk_tier: proposal.risk_tier,
          idempotency_key: idempotencyKey,
        },
      });
      return { ok: true, status: 200, payload: result };
    }
    // Practice account: stop before any connector, membership probe, Slack conversation claim or
    // in-service write. The HTTP layer already refuses a practising member's writes, so this is
    // the second line: anything that reaches execute under a practice session (an agent tool, a
    // route on the passthrough list by mistake) is recorded like a kill-switched send (simulated,
    // proposal stays approved, no execution result saved), so nothing practised can ever read as
    // executed, with the would-be payload so the member can see what would have gone out.
    const practiceActor = currentPracticeActor();
    if (practiceActor) {
      const result: AdminBotExecutionResult = {
        ...baseResult,
        status: "simulated",
        not_delivered_reason: PRACTICE_NOT_SENT_REASON,
      };
      this.recordAudit({
        type: "execution.practice",
        action_id: actionId,
        actor: practiceActor,
        details: {
          action_type: proposal.type,
          risk_tier: proposal.risk_tier,
          idempotency_key: idempotencyKey,
          not_delivered_reason: PRACTICE_NOT_SENT_REASON,
          practice: true,
          would_send: practicePayloadPreview(proposal),
        },
      });
      return { ok: true, status: 200, payload: result };
    }
    const membershipError = proposal.type.startsWith("calendar.")
      ? (calendarMembershipWriteError(
          proposal,
          this.store.listLabMembers(),
          resolveLabCalendar().id,
        ) ?? checkinNoteWriteError(proposal, this.store, resolveLabCalendar().id))
      : undefined;
    if (membershipError) {
      return this.executionFailure(proposal, membershipError.status, membershipError.message);
    }
    const chatClaim =
      proposal.type === "slack.collaborator_chat"
        ? beginCollaboratorChatExecution(this.store, proposal, Boolean(this.options.executor))
        : undefined;
    if (chatClaim && !chatClaim.ok) {
      return serviceError(chatClaim.status, chatClaim.message);
    }
    const collaboratorEffects = chatClaim?.ok ? chatClaim.effects : undefined;
    const collaboratorReceiptKey = chatClaim?.ok ? chatClaim.key : "";
    let handled: boolean;
    let delivered = true;
    let notDeliveredReason = "";
    let artifacts: Record<string, string> = {};
    let delivery: AdminBotDelivery | undefined;
    if (proposal.type === "deadline.publish") {
      const publication = deadlinePayload(proposal);
      if (!publication) {
        return this.executionFailure(proposal, 400, "deadline publication payload is invalid");
      }
      const publishedBy =
        proposal.approvals.at(-1)?.approver_id ??
        (!proposal.approval_requirement.requires_approval
          ? this.store.getLabMember(publication.submitter_member_id)?.id
          : undefined);
      if (!publishedBy) {
        return this.executionFailure(proposal, 409, "deadline publication has no named approver");
      }
      if (publication.deadline.stage) {
        const stage = publication.deadline.stage;
        const target = this.deadlineReadModel(DEADLINE_VENUES).find(
          (row) => deadlineBoardEntryId(row) === stage.venueId,
        ) as Record<string, unknown> | undefined;
        const conflict = stageProposalConflict(stage, target);
        if (conflict) {
          return this.executionFailure(proposal, 409, conflict);
        }
      }
      if (publication.previous_deadline_aoe) {
        const target = this.deadlineReadModel(DEADLINE_VENUES).find(
          (row) => deadlineBoardEntryId(row) === publication.deadline_id,
        ) as Record<string, unknown> | undefined;
        if (!target || target.deadline_aoe !== publication.previous_deadline_aoe) {
          return this.executionFailure(
            proposal,
            409,
            "Deadline changed; submit a fresh correction for review",
          );
        }
      }
      this.store.savePublishedDeadline({
        ...(publication.previous_deadline_aoe
          ? { previous_deadline_aoe: publication.previous_deadline_aoe }
          : {}),
        action_id: proposal.id,
        proposal_id: publication.proposal_id,
        deadline_id: publication.deadline_id,
        revision: publication.revision,
        deadline: publication.deadline,
        published_at: now,
        published_by_member_id: publishedBy,
      });
      this.recordAudit({
        type: "deadline_proposal.published",
        action_id: proposal.id,
        actor: publishedBy,
        details: {
          proposal_id: publication.proposal_id,
          deadline_id: publication.deadline_id,
          revision: publication.revision,
        },
      });
      handled = true;
    } else if (proposal.type === "email_review.resolve") {
      // Handled here rather than by a connector, like `deadline.publish` above and for the same
      // reason: the effect is a write to this store, not a message leaving the building, so there
      // is no external call for a connector to make. Routing it outward would hit the fail-closed
      // rule -- no connector handles this type, and nothing may be recorded as executed that
      // nothing performed.
      const settlement = emailReviewResolutionPayload(proposal);
      if (!settlement) {
        return this.executionFailure(proposal, 400, "email review resolution payload is invalid");
      }
      // The approver is the resolver. Read off the approval rather than the payload so the name in
      // the audit row is the person the channel authenticated -- the whole reason this is an
      // approval and not a tool call -- and fail closed when there is none, exactly as a deadline
      // publication does.
      const resolvedBy = proposal.approvals.at(-1)?.approver_id;
      if (!resolvedBy) {
        return this.executionFailure(
          proposal,
          409,
          "email review resolution has no named approver",
        );
      }
      // One store transaction from the checks to the last write. The safe path's apply writes the
      // stage and withdraws this proposal in a transaction of its own, so with SQLite's writer lock
      // the two run one after the other, even from two processes: whichever runs second sees the
      // other's writes and fails here, instead of both reading "not settled" and both writing.
      const settled = this.inStoreTransaction(
        (): AdminBotServiceResponse<Record<string, string>> => {
          // The apply may have withdrawn this proposal after it was approved and before this ran.
          if (this.store.getProposal(proposal.id)?.status === "rejected") {
            return serviceError(409, "this proposal was withdrawn before it executed");
          }
          // A reply the safe path already applied is settled. A stale proposal for it may have
          // been approved before the apply withdrew it; it must not write the reply twice.
          const appliedBy = this.liveReminderReplyApply(settlement.message_id);
          if (appliedBy) {
            return serviceError(409, `this reply was already applied by ${appliedBy}`);
          }
          const applied = this.resolveEmailReview({
            messageId: settlement.message_id,
            resolution: settlement.resolution,
            actor: resolvedBy,
          });
          // Its own guards decide this: the item may have been settled in the Control UI while
          // the approval sat in Slack, or the stage it would close may have shut since. Either
          // way the execution fails with that reason instead of reporting a resolution that did
          // not happen.
          if (!applied.ok) {
            return applied;
          }
          // A reminder reply's proposal carries the nudges it answers. They are quieted only
          // now, once an admin has approved: a rejected proposal leaves the reminders as they were.
          const snoozed = this.snoozeReminderReplyTargets(proposal, settlement.resolution);
          return {
            ok: true as const,
            status: 200,
            payload: {
              resolution: applied.payload.resolution,
              evidence_recorded: String(applied.payload.evidence_recorded),
              ...(snoozed > 0 ? { snoozed: String(snoozed) } : {}),
            },
          };
        },
      );
      if (!settled.ok) {
        return this.executionFailure(proposal, settled.status, settled.error.message);
      }
      artifacts = settled.payload;
      handled = true;
    } else if (
      proposal.type === "reminder_reply.apply" ||
      proposal.type === "reminder_reply.undo"
    ) {
      // In-service like `email_review.resolve`: the write is to this store. No approver: only the
      // service creates these (createProposal refuses them), and the apply is re-checked here
      // against the live match and the safe-auto rule before anything is written.
      const outcome =
        proposal.type === "reminder_reply.apply"
          ? // One store transaction for the re-check, the stage write and the withdrawal of every
            // review proposal still open for this reply. A crash in between leaves none of it, and
            // a resolve execute in another process waits for the commit and then sees both.
            this.inStoreTransaction((): AdminBotServiceResponse<Record<string, string>> => {
              const why = this.reminderReplyApplyProblem(proposal);
              if (why) {
                return serviceError(409, why);
              }
              const applied = executeReminderReplyApply(this.reminderReplyAutoDeps(), proposal);
              if (!applied.ok) {
                return applied;
              }
              const messageId = parseApplyPayload(proposal)?.review.message_id;
              const superseded = messageId
                ? this.withdrawReviewProposals(messageId, "adminbot")
                : [];
              this.afterReminderReplyStageWrite?.();
              return {
                ...applied,
                payload: superseded.length
                  ? { ...applied.payload, superseded: superseded.join(",") }
                  : applied.payload,
              };
            })
          : executeReminderReplyUndo(
              this.reminderReplyAutoDeps(),
              proposal,
              String(
                (proposal.proposed_payload as { requested_by?: unknown } | undefined)
                  ?.requested_by ?? "",
              ) || "unknown",
            );
      if (!outcome.ok) {
        return this.executionFailure(proposal, outcome.status, outcome.error.message);
      }
      artifacts = outcome.payload;
      handled = true;
    } else if (
      proposal.type === "duplicate_check.merge" ||
      proposal.type === "duplicate_check.close"
    ) {
      // In-service: the merge is a write to this store. No approver: only answerDuplicateCheck
      // creates these (createProposal refuses them), and the outcome is re-checked here against
      // the sent question and the live records, inside one transaction with every write.
      const outcome = this.inStoreTransaction(() => this.executeDuplicateCheckOutcome(proposal));
      if (!outcome.ok) {
        return this.executionFailure(proposal, outcome.status, outcome.error.message);
      }
      artifacts = outcome.payload;
      handled = true;
    } else if (
      proposal.type === "slack_reaction.apply" ||
      proposal.type === "slack_reaction.review"
    ) {
      // In-service: a reaction's write is to this store. `apply` has no approver -- only the
      // reaction pass files it (createProposal refuses the type) -- so what it writes is rebuilt
      // here from the nudge and the live records and must match what was filed.
      const outcome = this.inStoreTransaction(() => this.executeSlackReaction(proposal));
      if (!outcome.ok) {
        return this.executionFailure(proposal, outcome.status, outcome.error.message);
      }
      artifacts = outcome.payload;
      handled = true;
    } else if (proposal.type === "lab_member.remove") {
      // In-service for the same reason as the two arms above: deleting a roster record is a write
      // to this store, and no connector could perform it.
      const removal = labMemberRemovalPayload(proposal);
      if (!removal) {
        return this.executionFailure(proposal, 400, "member removal payload is invalid");
      }
      const removedBy = proposal.approvals.at(-1)?.approver_id;
      if (!removedBy) {
        return this.executionFailure(proposal, 409, "member removal has no named approver");
      }
      const member = this.store.getLabMember(removal.member_id);
      if (!member) {
        return this.executionFailure(proposal, 404, "member not found");
      }
      // The record may have been relinked or renamed while the approval sat. Removing whoever now
      // holds the id would delete somebody the admin never looked at, so a drift fails instead.
      if ((member.slack_user_id?.trim() ?? "") !== removal.slack_user_id) {
        return this.executionFailure(
          proposal,
          409,
          "member's Slack account changed since the removal was proposed",
        );
      }
      // Never forced: a credentialed account, the head professor and the approver themselves are
      // refused here exactly as on the Members tab.
      const deleted = this.deleteLabMember({ memberId: member.id, actorId: removedBy });
      if (!deleted.ok) {
        return this.executionFailure(proposal, deleted.status, deleted.error.message);
      }
      artifacts = { deleted_id: deleted.payload.deleted_id };
      handled = true;
    } else {
      if (proposal.type === "reminder_reply.confirm") {
        // The connector sends whatever the payload says, so the payload is checked first: the
        // fixed receipt, for an apply that ran, to that member's roster address. Nothing else.
        const why = this.reminderReplyConfirmProblem(proposal);
        if (why) {
          return this.executionFailure(proposal, 409, why);
        }
      }
      if (proposal.type === "duplicate_check.ask") {
        // The same rule for the question: the fixed template for these two papers, to an author's
        // roster address.
        const why = this.duplicateCheckAskProblem(proposal);
        if (why) {
          return this.executionFailure(proposal, 409, why);
        }
      }
      if (!this.options.executor) {
        return this.executionFailure(proposal, 501, "no live connector is configured");
      }
      delivery = beginDeliveryAttempt(this.deliveries, proposal, now);
      try {
        const outcome = await this.options.executor.execute(proposal);
        handled = outcome.handled;
        delivered = outcome.delivered !== false;
        notDeliveredReason = outcome.reason ?? "";
        artifacts = outcome.artifacts ?? {};
        if (collaboratorEffects) {
          collaboratorEffects.finishEffect(
            collaboratorReceiptKey,
            artifacts.outcome
              ? { ...artifacts, action_id: actionId }
              : { outcome: "unknown", action_id: actionId },
          );
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "connector execution failed";
        this.settleDelivery(delivery, { kind: "error", message });
        return this.executionFailure(proposal, 502, message);
      }
    }
    if (!handled) {
      return this.executionFailure(
        proposal,
        501,
        `no live connector handles action type ${proposal.type}`,
      );
    }
    // Recognized but deliberately not performed -- a connector's delivery kill switch. Recorded
    // exactly like a dry run, and for the same reason: nothing reached the outside world, so
    // nothing may be stored as executed. The proposal stays approved and no execution result is
    // saved, so flipping the switch and executing again really delivers rather than replaying a
    // cached answer.
    if (!delivered && collaboratorEffects) {
      return this.executionFailure(
        proposal,
        409,
        "Slack outcome is uncertain; inspect the retained conversation receipt before any further action.",
      );
    }
    if (!delivered) {
      const reason = notDeliveredReason || "connector declined to deliver";
      this.settleDelivery(delivery, { kind: "not_delivered", reason });
      // The reason travels back with the answer: a caller told only "simulated" reports a click
      // that sent nothing as if it had, which is how a refused guide looked sent on the website.
      const result: AdminBotExecutionResult = {
        ...baseResult,
        status: "simulated",
        not_delivered_reason: reason,
      };
      this.recordAudit({
        type: "execution.simulated",
        action_id: actionId,
        details: {
          action_type: proposal.type,
          risk_tier: proposal.risk_tier,
          idempotency_key: idempotencyKey,
          not_delivered_reason: reason,
        },
      });
      return { ok: true, status: 200, payload: result };
    }
    const result: AdminBotExecutionResult = {
      ...baseResult,
      status: "executed",
      // Handed back to the caller that asked for the execution -- the hourly digest keeps the
      // Slack message it posted so the next hour can edit that message rather than add another.
      ...(Object.keys(artifacts).length ? { artifacts } : {}),
    };
    this.recordExecutedArtifacts(proposal, artifacts, now);
    this.settleDelivery(delivery, { kind: "delivered", artifacts });
    proposal.status = "executed";
    proposal.updated_at = now;
    this.store.updateProposal(proposal);
    this.store.saveExecutionResult(result);
    reconcileExecutedBirthday(this.calendarProposalDeps, proposal, now);
    this.recordAudit({
      type: "execution.executed",
      action_id: actionId,
      details: {
        action_type: proposal.type,
        risk_tier: proposal.risk_tier,
        idempotency_key: idempotencyKey,
      },
    });
    return { ok: true, status: 200, payload: result };
  }

  private executionFailure(
    proposal: AdminBotStoredProposal,
    status: number,
    message: string,
  ): AdminBotServiceResponse<AdminBotExecutionResult> {
    this.recordAudit({
      type: "execution.failed",
      action_id: proposal.id,
      details: {
        action_type: proposal.type,
        risk_tier: proposal.risk_tier,
        error: message,
      },
    });
    // An expired Google token or a missing gog fails every later mail the same way, so admins hear
    // about it now rather than at the next health pass. Only that issue kind: the rest of the pass
    // (Slack Connect proposals, stale-job checks) stays on its own schedule.
    if (/\bgog\b/u.test(message) && needsOperatorForMailFailure(classifyMailSendFailure(message))) {
      const health = this.automationHealth();
      if (health.ok) {
        this.alertAdminsOfIssues(
          health.payload.issues.filter((issue) => issue.kind === "google_credentials"),
          "adminbot",
          new Date(),
        );
      }
    }
    return serviceError(status, message);
  }

  listAuditEvents(): AdminBotAuditEvent[] {
    return this.store.listAuditEvents();
  }

  /** Records how a tracked send ended, schedules a retry if one can help, and audits it. */
  private settleDelivery(
    delivery: AdminBotDelivery | undefined,
    result: DeliveryAttemptResult,
  ): void {
    if (!delivery) {
      return;
    }
    const now = new Date();
    const record = finishDeliveryAttempt(this.deliveries, delivery, result, now.toISOString());
    const scheduled =
      record.status === "failed"
        ? scheduleDeliveryRetry(this.deliveries, record.action_id, resolveRetryDelaysSeconds(), now)
        : undefined;
    const final = scheduled ?? record;
    this.recordAudit({
      type:
        final.status === "delivered"
          ? "delivery.sent"
          : final.status === "gave_up"
            ? "delivery.gave_up"
            : "delivery.failed",
      action_id: final.action_id,
      details: {
        channel: final.channel,
        recipient: final.recipient,
        ...(final.member_id ? { member_id: final.member_id } : {}),
        status: final.status,
        attempt: final.attempt_count,
        ...(final.proof ? { proof: final.proof } : {}),
        ...(final.last_error && final.status !== "delivered" ? { error: final.last_error } : {}),
        ...(final.needs_check ? { needs_check: true } : {}),
        ...(final.next_attempt_at ? { next_attempt_at: final.next_attempt_at } : {}),
      },
    });
  }

  listDeliveries(filter: AdminBotDeliveryFilter = {}): AdminBotDelivery[] {
    return this.deliveries.list(filter);
  }

  getDelivery(actionId: string): AdminBotDelivery | undefined {
    return this.deliveries.get(actionId);
  }

  /**
   * Asks the provider whether a send arrived and records the answer. A message found there is
   * marked delivered with the provider's ids; an absent one keeps its status (the retry pass
   * decides what to do with it). Read-only towards the provider: nothing is ever sent from here.
   */
  async verifyDelivery(
    actionId: string,
    verify: DeliveryVerifier,
  ): Promise<AdminBotServiceResponse<AdminBotDelivery & { found?: boolean }>> {
    const record = this.deliveries.get(actionId);
    const proposal = this.store.getProposal(actionId);
    if (!record || !proposal) {
      return serviceError(404, "no delivery record for that action");
    }
    let check: Awaited<ReturnType<DeliveryVerifier>>;
    try {
      check = await verify(record, proposal);
    } catch (error) {
      return serviceError(
        502,
        `could not check the provider: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (!check) {
      return serviceError(501, `no reader is configured to check ${record.channel} deliveries`);
    }
    const nowIso = new Date().toISOString();
    record.attempts.push({
      at: nowIso,
      outcome: check.found ? "verified_sent" : "verified_absent",
    });
    if (check.found) {
      const wasDelivered = record.status === "delivered";
      record.status = "delivered";
      record.proof = { ...record.proof, ...check.proof };
      delete record.needs_check;
      delete record.next_attempt_at;
      if (!wasDelivered) {
        this.recordAudit({
          type: "delivery.reconciled",
          action_id: actionId,
          details: { channel: record.channel, found: true, proof: record.proof },
        });
      }
    } else {
      delete record.needs_check;
    }
    record.updated_at = nowIso;
    this.deliveries.save(record);
    return { ok: true, status: 200, payload: { ...record, found: check.found } };
  }

  /**
   * The retry pass (cron, every few minutes). For each due record: one whose last outcome is lost
   * is checked with the provider first -- found means delivered, and only a confirmed absence lets
   * it be sent again; when the provider cannot be asked it is given up for a person to look at,
   * never resent. Everything else is executed again through the normal path, which records the
   * new attempt and schedules the next retry or gives up.
   */
  async runDeliveryRetries(options: {
    verify: DeliveryVerifier;
    now?: Date;
    limit?: number;
  }): Promise<AdminBotDeliveryRetryRun> {
    const now = options.now ?? new Date();
    const due = this.deliveries.listDue(now.toISOString(), options.limit ?? 20);
    const run: AdminBotDeliveryRetryRun = {
      checked: due.length,
      retried: [],
      delivered: [],
      verified_sent: [],
      gave_up: [],
      still_retrying: [],
    };
    for (const record of due) {
      const id = record.action_id;
      if (record.needs_check) {
        const checked = await this.verifyDelivery(id, options.verify);
        if (checked.ok && checked.payload.found) {
          run.verified_sent.push(id);
          continue;
        }
        if (!checked.ok) {
          const latest = this.deliveries.get(id) ?? record;
          latest.status = "gave_up";
          latest.last_error = `${latest.last_error ?? "send failed"}; could not confirm with the provider (${checked.error.message}), so it was not resent -- check before sending again`;
          delete latest.next_attempt_at;
          latest.updated_at = now.toISOString();
          this.deliveries.save(latest);
          this.recordAudit({
            type: "delivery.gave_up",
            action_id: id,
            details: {
              channel: latest.channel,
              recipient: latest.recipient,
              error: latest.last_error,
            },
          });
          run.gave_up.push(id);
          continue;
        }
      }
      const proposal = this.store.getProposal(id);
      if (!proposal || proposal.status !== "approved") {
        // Executed some other way, or withdrawn: nothing left to retry.
        const latest = this.deliveries.get(id) ?? record;
        latest.status = proposal?.status === "executed" ? "delivered" : "failed";
        delete latest.next_attempt_at;
        latest.updated_at = now.toISOString();
        this.deliveries.save(latest);
        continue;
      }
      this.recordAudit({
        type: "delivery.retried",
        action_id: id,
        details: {
          channel: record.channel,
          recipient: record.recipient,
          attempt: record.attempt_count + 1,
        },
      });
      run.retried.push(id);
      await this.execute(id, { dry_run: false });
      const after = this.deliveries.get(id);
      if (after?.status === "delivered") {
        run.delivered.push(id);
      } else if (after?.status === "gave_up") {
        run.gave_up.push(id);
      } else if (after?.status === "retrying") {
        run.still_retrying.push(id);
      }
    }
    return run;
  }

  /** One cron run, as reported by scripts/lib/adminbot-cron-run.sh. */
  recordAutomationHeartbeat(
    actor: string,
    input: {
      job?: unknown;
      ok?: unknown;
      cron?: unknown;
      exit_code?: unknown;
      detail?: unknown;
      duration_ms?: unknown;
      metrics?: unknown;
    },
  ): AdminBotServiceResponse<{ recorded: true }> {
    const job = typeof input.job === "string" ? input.job.trim() : "";
    if (!/^[a-z0-9][a-z0-9-]{0,79}$/u.test(job) || typeof input.ok !== "boolean") {
      return serviceError(400, "job (a cron job name) and ok (boolean) are required");
    }
    this.recordAudit({
      type: "automation_health.heartbeat",
      actor,
      details: {
        job,
        ok: input.ok,
        ...(typeof input.cron === "string" ? { cron: input.cron.slice(0, 64) } : {}),
        ...(typeof input.exit_code === "number" ? { exit_code: input.exit_code } : {}),
        ...(typeof input.detail === "string" && input.detail.trim()
          ? { detail: input.detail.trim().slice(0, 300) }
          : {}),
        // How long the run took and what it counted, for the admin usage page. Counters only:
        // cleanRunMetrics drops anything that is not a short name and a non-negative integer.
        ...(typeof input.duration_ms === "number" &&
        Number.isSafeInteger(input.duration_ms) &&
        input.duration_ms >= 0
          ? { duration_ms: Math.min(input.duration_ms, 7 * 24 * 3_600_000) }
          : {}),
        ...((metrics) => (metrics ? { metrics } : {}))(cleanRunMetrics(input.metrics)),
      },
    });
    return { ok: true, status: 200, payload: { recorded: true } };
  }

  /** Every open automation issue: the dashboard read. Nothing is sent. */
  automationHealth(
    now = new Date(),
  ): AdminBotServiceResponse<{ checked_at: string; issues: AutomationHealthIssue[] }> {
    return {
      ok: true,
      status: 200,
      payload: {
        checked_at: now.toISOString(),
        issues: automationHealthIssues(
          this.store.listAuditEvents(),
          (id) => this.failedInviteProposal(id),
          now,
          // A rejected proposal hands the person back to the manual list: the admin said no to
          // the invitation, not to the person being in the channel.
          (block) => {
            const status = this.slackConnectProposalFor(block)?.status;
            return status !== undefined && status !== "rejected";
          },
        ),
      },
    };
  }

  /**
   * The Slack Connect proposal standing in for a refused channel invite, if one was filed.
   *
   * Matched on the address and channel in its payload, not on the member id, because the address is
   * what Slack is asked to invite and the member's address can change after the proposal was filed.
   */
  private slackConnectProposalFor(block: SlackInviteBlock): AdminBotStoredProposal | undefined {
    const email = this.slackConnectAddress(block)?.toLowerCase();
    if (!email) {
      return undefined;
    }
    return this.store.listProposalsByType("slack.connect_invite").find((proposal) => {
      const payload = (proposal.proposed_payload ?? {}) as Record<string, unknown>;
      return (
        typeof payload.email === "string" &&
        payload.email.trim().toLowerCase() === email &&
        typeof payload.channel === "string" &&
        payload.channel.replace(/^#/u, "").toLowerCase() === block.channel
      );
    });
  }

  /** Where a Slack Connect invite for a refused invite would go: the member's roster address. */
  private slackConnectAddress(block: SlackInviteBlock): string | undefined {
    if (block.scope !== "member" || !SLACK_CONNECT_INVITE_REASONS.has(block.reason)) {
      return undefined;
    }
    const member = this.store
      .listLabMembers()
      .find((entry) => entry.slack_user_id?.trim() === block.user_id);
    const email = member ? adminBotSlackInviteEmail(member) : "";
    return email || undefined;
  }

  /**
   * One Slack Connect proposal per person Slack refused because they are in another workspace.
   *
   * Filed, never executed: an invitation mails somebody outside the lab, so `slack.connect_invite`
   * waits for an admin (T3). Filed once per address and channel whatever became of it -- an admin who
   * rejected it has decided, and asking again every hour would undo that decision by attrition.
   */
  private proposeSlackConnectInvites(now: Date): string[] {
    const filed: string[] = [];
    for (const block of slackInviteBlocks(
      this.store.listAuditEvents(),
      (id) => this.failedInviteProposal(id),
      now,
    )) {
      const email = this.slackConnectAddress(block);
      if (!email || this.slackConnectProposalFor(block)) {
        continue;
      }
      const member = this.store
        .listLabMembers()
        .find((entry) => entry.slack_user_id?.trim() === block.user_id);
      const created = this.createProposal({
        type: "slack.connect_invite",
        summary: `Invite ${member?.name ?? email} to #${block.channel} through Slack Connect: they are in another Slack workspace, so the bot cannot add them directly (${block.reason})`,
        target: { service: "slack", channel: "slack", target: email },
        proposed_payload: {
          email,
          channel: block.channel,
          ...(member ? { member_id: member.id } : {}),
        },
        undo_plan: "Revoke the invitation in the channel's Slack Connect settings.",
      });
      if (created.ok) {
        filed.push(created.payload.id);
      }
    }
    return filed;
  }

  /**
   * Tell the admins about each open issue, once a week at most per issue.
   *
   * Through the notifications on their own page rather than Slack: one of the things this reports
   * is Slack refusing the bot, and an alert that travels over the broken path is not an alert. The
   * key changes when the problem does -- a second person needing a manual invite is a new key --
   * so something new is heard about at once, and something unchanged is repeated weekly until
   * somebody fixes it.
   */
  private automationAlertAdmins(): AdminBotLabMember[] {
    return this.store
      .listLabMembers()
      .filter(
        (member) =>
          adminBotIsAdminOrAbove(member.privilege_level) && !adminBotIsAlumniMember(member),
      );
  }

  /**
   * Files each issue as an "automation" notification to every admin, at most once a week per issue
   * key (the automation_health ledger). Shared by the health pass and by the execution path, which
   * raises a Google credential failure the moment it happens rather than at the next pass.
   */
  private alertAdminsOfIssues(
    issues: readonly AutomationHealthIssue[],
    actor: string,
    now: Date,
  ): string[] {
    const admins = this.automationAlertAdmins();
    const ledger = this.nudgeLedgerIndex();
    const nowIso = now.toISOString();
    const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const alerted: string[] = [];
    // Nobody to tell is not the same as told: leave the ledger alone so the first admin hears it.
    for (const issue of admins.length > 0 ? issues : []) {
      const said = ledger.get(`automation_health|${issue.key}`);
      if (said?.last_nudged_at && said.last_nudged_at > weekAgo) {
        continue;
      }
      for (const admin of admins) {
        this.store.saveMemberNotification({
          id: `notif_${randomUUID()}`,
          member_id: admin.id,
          kind: "automation",
          title: issue.label,
          body: issue.detail,
          tab: "adminbotSettings",
          created_at: nowIso,
        });
      }
      this.store.saveNudgeLedgerEntry({
        domain: "automation_health",
        subject_id: issue.key,
        member_id: actor,
        last_nudged_at: nowIso,
        nudge_count: (said?.nudge_count ?? 0) + 1,
      });
      alerted.push(issue.key);
    }
    return alerted;
  }

  raiseAutomationHealthAlerts(
    actor: string,
    now = new Date(),
  ): AdminBotServiceResponse<{
    issues: number;
    alerted: string[];
    admins: number;
    connect_invites_proposed: string[];
  }> {
    // Before the issues are read, so a person who just got a proposal is not also reported as a
    // manual invite on the same pass.
    const connectInvitesProposed = this.proposeSlackConnectInvites(now);
    const health = this.automationHealth(now);
    if (!health.ok) {
      return health;
    }
    const admins = this.automationAlertAdmins();
    const nowIso = now.toISOString();
    const alerted = this.alertAdminsOfIssues(health.payload.issues, actor, now);
    // And the other way: an alert whose issue is gone (the job ran clean, the failures aged out of
    // the 24h window) comes off the dashboard. Matched on the title, which is the issue's label and
    // does not carry the counts that change from pass to pass.
    const open = new Set(health.payload.issues.map((issue) => issue.label));
    for (const admin of admins) {
      for (const notification of this.store.listMemberNotifications(admin.id)) {
        if (
          notification.kind === "automation" &&
          !notification.resolved_at &&
          !open.has(notification.title)
        ) {
          this.store.saveMemberNotification({
            ...notification,
            read_at: notification.read_at ?? nowIso,
            resolved_at: nowIso,
          });
        }
      }
    }
    if (alerted.length > 0) {
      this.recordAudit({
        type: "automation_health.alerted",
        actor,
        details: { issue_keys: alerted, admin_count: admins.length },
      });
    }
    return {
      ok: true,
      status: 200,
      payload: {
        issues: health.payload.issues.length,
        alerted,
        admins: admins.length,
        connect_invites_proposed: connectInvitesProposed,
      },
    };
  }

  /**
   * Records whether the OpenReview account could log in, for the automation health pass.
   *
   * Only changes are recorded, per check -- its first refusal, and its first success after one --
   * so an hourly check against a broken login is one audit event, not one per hour. Per check
   * because each has its own session: a cached token's success is not a login that worked. The health pass
   * turns an outstanding refusal into an admin alert and clears it once a login works again.
   * A refusal means OpenReview answered and said no; an unreachable OpenReview is not recorded.
   */
  recordOpenReviewLogin(
    source: "citation_checks" | "integrity_checks",
    result: { ok: true } | { ok: false; error: string },
  ): void {
    const rejected = (this.openReviewLoginRejected ??= new Set(
      openReviewRejectedLogins(this.store.listAuditEvents()).keys(),
    ));
    if (result.ok === rejected.has(source)) {
      this.recordAudit({
        type: result.ok ? "openreview.login_restored" : "openreview.login_rejected",
        actor: "adminbot",
        details: result.ok ? { source } : { source, error: result.error },
      });
      if (result.ok) {
        rejected.delete(source);
      } else {
        rejected.add(source);
      }
    }
  }

  // Anonymous reimbursement use has no member to attribute it to, so the audit trail is the only
  // record that a submission happened and the only way to spot abuse of the open endpoint.
  recordAnonymousReimbursementUse(details: {
    route: string;
    ip?: string;
    outcome: "accepted" | "rate_limited";
  }): void {
    this.recordAudit({ type: "reimbursement.anonymous_use", actor: "anonymous", details });
  }

  getProposal(actionId: string): AdminBotStoredProposal | undefined {
    return this.store.getProposal(actionId);
  }

  currentAnnouncement(): AnnouncementState {
    const notice = this.resolveSettings().maintenance_notice ?? null;
    return { notice, revision: createHash("sha256").update(JSON.stringify(notice)).digest("hex") };
  }

  /** The caller must pass the maintainer guard. Never dispatch Slack as a side effect. */
  publishAnnouncement(
    input: AnnouncementInput,
    actor: string,
  ): AdminBotServiceResponse<AnnouncementResult> {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      return serviceError(400, "An announcement object is required.");
    }
    const { clear = false, expected_revision, dry_run = true, ...fields } = input;
    if (
      typeof clear !== "boolean" ||
      typeof dry_run !== "boolean" ||
      (clear && Object.keys(fields).length)
    ) {
      return serviceError(400, "Clear the notice separately from publishing a new one.");
    }
    const current = this.currentAnnouncement();
    const now = Date.now();
    const notice = clear ? null : { phase: "announcement", ...fields };
    if (notice && (!validMaintenanceNotice(notice) || Date.parse(notice.expires_at) <= now)) {
      return serviceError(
        400,
        "Provide a message (1–320 characters), show_at and future expires_at with time zones, up to 60 days apart. Only planned notices accept starts_at.",
      );
    }
    if (expected_revision !== undefined && expected_revision !== current.revision) {
      return serviceError(
        409,
        "Announcement changed. Check the current revision before trying again.",
      );
    }
    if (
      !dry_run &&
      !expected_revision &&
      (clear || (current.notice && Date.parse(current.notice.expires_at) > now))
    ) {
      return serviceError(409, "Use the current --expected-revision to replace or clear a notice.");
    }
    if (!dry_run) {
      const next = { ...this.resolveSettings(), updated_at: new Date(now).toISOString() };
      if (notice) next.maintenance_notice = notice;
      else delete next.maintenance_notice;
      this.store.saveSettings(next);
      this.recordAudit({
        type: "settings.updated",
        actor,
        details: {
          maintenance_phase: notice?.phase ?? "cleared",
          previous_revision: current.revision,
        },
      });
    }
    return {
      ok: true,
      status: 200,
      payload: {
        notice,
        revision: dry_run ? current.revision : this.currentAnnouncement().revision,
        dry_run,
        website_updated: !dry_run,
        slack_handoff: notice
          ? { channel: "#jinesis-active", text: notice.message, sent: false }
          : null,
      },
    };
  }

  getSettings(): AdminBotServiceResponse<AdminBotSettings> {
    return { ok: true, status: 200, payload: this.resolveSettings() };
  }

  /** The member's practice switch, or undefined when practice was never set for them. */
  practiceAccount(memberId: string): AdminBotPracticeAccount | undefined {
    return this.resolveSettings().practice_accounts?.[memberId];
  }

  /** True while the member's writes are to be stopped (kernel/practice-mode.ts). */
  isPracticing(memberId: string): boolean {
    return this.practiceAccount(memberId)?.enabled === true;
  }

  listPracticeAccounts(): Record<string, AdminBotPracticeAccount> {
    return { ...this.resolveSettings().practice_accounts };
  }

  /**
   * Switches practice and/or self-toggle for one member. A member set for the first time may
   * switch it themselves unless told otherwise. Who may call this is the route's question.
   */
  setPracticeAccount(
    memberId: string,
    patch: { enabled?: boolean; allow_self_toggle?: boolean },
    actor: string,
  ): AdminBotPracticeAccount {
    const current = this.resolveSettings();
    const before = current.practice_accounts?.[memberId];
    const next: AdminBotPracticeAccount = {
      enabled: patch.enabled ?? before?.enabled ?? false,
      allow_self_toggle: patch.allow_self_toggle ?? before?.allow_self_toggle ?? true,
      updated_at: new Date().toISOString(),
      updated_by: actor,
    };
    this.store.saveSettings({
      ...current,
      practice_accounts: { ...current.practice_accounts, [memberId]: next },
    });
    this.recordAudit({
      type: "practice.changed",
      actor,
      details: {
        member_id: memberId,
        enabled: next.enabled,
        allow_self_toggle: next.allow_self_toggle,
        ...(before
          ? { was: { enabled: before.enabled, allow_self_toggle: before.allow_self_toggle } }
          : {}),
      },
    });
    return next;
  }

  /** A practising member's write that was stopped before its handler ran. */
  recordPracticeBlocked(actor: string, details: Record<string, unknown>): void {
    this.recordAudit({ type: "practice.blocked", actor, details });
  }

  /** The member's own practice trail, newest first: blocked writes and practised executions. */
  practiceLog(memberId: string, limit = 200): AdminBotAuditEvent[] {
    // By type, which the stores answer from an index, rather than a scan of the whole log.
    const since = new Date(0).toISOString();
    return (
      [
        ...this.store.listAuditEventsSince("practice.blocked", since),
        ...this.store.listAuditEventsSince("execution.practice", since),
      ]
        .filter((event) => event.actor === memberId)
        // The stores list oldest first; reversing before the stable sort keeps rows written in the
        // same millisecond newest first too.
        .reverse()
        .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
        .slice(0, limit)
    );
  }

  /** The member the settings name as the lab's PI, or undefined when none is set. */
  headProfessorMemberId(): string | undefined {
    return this.resolveSettings().head_professor_member_id?.trim() || undefined;
  }

  /**
   * The Slack Connect invite already minted for this address and channel, if any.
   *
   * Returns the row whatever its age; freshness is the caller's question, and
   * `adminBotSlackConnectInviteIsFresh` is how it is asked. Keeping a stale row lets an operator
   * see when somebody was last invited, which is what gets asked when a link stops working.
   */
  getSlackConnectInvite(email: string, channelId: string): AdminBotSlackConnectInvite | undefined {
    return this.store.getSlackConnectInvite(email, channelId);
  }

  saveSlackConnectInvite(invite: AdminBotSlackConnectInvite): void {
    this.store.saveSlackConnectInvite(invite);
  }

  updateSettings(settings: AdminBotSettingsInput): AdminBotServiceResponse<AdminBotSettings> {
    const validation = validateSettings(settings);
    if (validation) {
      return serviceError(400, validation);
    }
    const current = this.resolveSettings();
    const activenessExemptIds = settings.activeness_exempt_member_ids
      ? [...new Set(settings.activeness_exempt_member_ids.map((id) => id.trim()).filter(Boolean))]
      : undefined;
    // Refused rather than stored: an id that matches nobody would look like an exemption while
    // exempting nobody, and the member it was meant for would be warned.
    const inactivityExemptChannels = settings.public_channel_inactivity_exempt_channels
      ? [
          ...new Set(
            settings.public_channel_inactivity_exempt_channels
              .map((name) => name.trim().replace(/^#/u, ""))
              .filter(Boolean),
          ),
        ]
      : undefined;
    const unknownExempt = activenessExemptIds?.filter((id) => !this.store.getLabMember(id));
    if (unknownExempt?.length) {
      return serviceError(400, `activeness exemption names unknown member: ${unknownExempt[0]}`);
    }
    const headProfessorMemberId = normalizeOptionalString(settings.head_professor_member_id);
    const headProfessorWhatsapp = normalizeOptionalString(settings.head_professor_whatsapp);
    const labManagerMemberId = normalizeOptionalString(settings.lab_manager_member_id);
    const applicantSheetId = normalizeOptionalString(settings.applicant_sheet_id);
    const reimbursementDcsEmail = normalizeOptionalString(settings.reimbursement_dcs_email);
    const reimbursementMpiEmail = normalizeOptionalString(settings.reimbursement_mpi_email);
    // The partner desks, normalized exactly as the two reimbursement addresses above are.
    //
    // Note what that inherits: `normalizeOptionalString` turns "" into undefined, so an empty
    // field reads as "not supplied" and leaves a configured desk in place. A desk therefore
    // cannot be un-set through this call -- switching a partner report off means clearing the
    // row some other way. Kept consistent with its siblings rather than special-cased here,
    // because two settings fields that disagree about what blank means is worse than one
    // limitation that applies to all of them.
    const dcsServerAccessEmail = normalizeOptionalString(settings.dcs_server_access_email);
    const vectorRosterEmail = normalizeOptionalString(settings.vector_roster_email);
    const papersSubmissionReportEmail = normalizeOptionalString(
      settings.papers_submission_report_email,
    );
    const papersAcceptanceDcsEmail = normalizeOptionalString(settings.papers_acceptance_dcs_email);
    const papersAcceptanceVectorEmail = normalizeOptionalString(
      settings.papers_acceptance_vector_email,
    );
    const papersAcceptanceSriEmail = normalizeOptionalString(settings.papers_acceptance_sri_email);
    // A list, so it is normalized by dropping blanks rather than by trimming one string. An empty
    // array is a real answer -- "nobody at MPI is on this" -- and is kept rather than discarded.
    const papersAcceptanceMpiEmails = settings.papers_acceptance_mpi_emails
      ?.map((address) => address.trim())
      .filter(Boolean);
    const recLetterReminderCcEmails = settings.rec_letter_reminder_cc_emails
      ?.map((address) => address.trim())
      .filter(Boolean);
    const applicantLastReviewedAt = normalizeOptionalString(settings.applicant_last_reviewed_at);
    const groupMeetingTime = normalizeOptionalString(settings.group_meeting_time);
    const groupMeetingTimezone = normalizeOptionalString(settings.group_meeting_timezone);
    // The standing local event's audience. Setting the city is what opts the lab into stamping
    // every member's sign-in with a place (workflows/identity/auth.ts) -- clearing it stops the
    // collection, so the off switch is one empty field rather than a redeploy.
    const locationAudienceCity = normalizeOptionalString(settings.location_audience_city);
    const locationAudienceZone = normalizeOptionalString(settings.location_audience_zone);
    const locationAudienceEventId = normalizeOptionalString(settings.location_audience_event_id);
    const next: AdminBotSettings = {
      ...current,
      ...(typeof settings.cv_recency_window_months === "number"
        ? { cv_recency_window_months: settings.cv_recency_window_months }
        : {}),
      ...(reimbursementDcsEmail === undefined
        ? {}
        : { reimbursement_dcs_email: reimbursementDcsEmail }),
      ...(reimbursementMpiEmail === undefined
        ? {}
        : { reimbursement_mpi_email: reimbursementMpiEmail }),
      ...(dcsServerAccessEmail === undefined
        ? {}
        : { dcs_server_access_email: dcsServerAccessEmail }),
      ...(vectorRosterEmail === undefined ? {} : { vector_roster_email: vectorRosterEmail }),
      ...(papersSubmissionReportEmail === undefined
        ? {}
        : { papers_submission_report_email: papersSubmissionReportEmail }),
      ...(papersAcceptanceMpiEmails === undefined
        ? {}
        : { papers_acceptance_mpi_emails: papersAcceptanceMpiEmails }),
      ...(recLetterReminderCcEmails === undefined
        ? {}
        : { rec_letter_reminder_cc_emails: recLetterReminderCcEmails }),
      ...(papersAcceptanceDcsEmail === undefined
        ? {}
        : { papers_acceptance_dcs_email: papersAcceptanceDcsEmail }),
      ...(papersAcceptanceVectorEmail === undefined
        ? {}
        : { papers_acceptance_vector_email: papersAcceptanceVectorEmail }),
      ...(papersAcceptanceSriEmail === undefined
        ? {}
        : { papers_acceptance_sri_email: papersAcceptanceSriEmail }),
      ...(typeof settings.paper_escalation_business_days === "number"
        ? { paper_escalation_business_days: settings.paper_escalation_business_days }
        : {}),
      ...(typeof settings.meeting_minimum_minutes === "number"
        ? { meeting_minimum_minutes: settings.meeting_minimum_minutes }
        : {}),
      ...(headProfessorMemberId ? { head_professor_member_id: headProfessorMemberId } : {}),
      ...(headProfessorWhatsapp ? { head_professor_whatsapp: headProfessorWhatsapp } : {}),
      ...(locationAudienceCity === undefined
        ? {}
        : { location_audience_city: locationAudienceCity }),
      ...(locationAudienceZone === undefined
        ? {}
        : { location_audience_zone: locationAudienceZone }),
      ...(locationAudienceEventId === undefined
        ? {}
        : { location_audience_event_id: locationAudienceEventId }),
      ...(labManagerMemberId ? { lab_manager_member_id: labManagerMemberId } : {}),
      ...(applicantSheetId ? { applicant_sheet_id: applicantSheetId } : {}),
      ...(applicantLastReviewedAt ? { applicant_last_reviewed_at: applicantLastReviewedAt } : {}),
      // The meeting the pre-meeting reminders are aimed at. These were declared on the settings
      // type but never accepted here, so a write appeared to succeed and changed nothing -- the
      // reminder kept using the compiled-in default, which is the one failure a settings field
      // must not have.
      ...(typeof settings.group_meeting_weekday === "number" &&
      settings.group_meeting_weekday >= 0 &&
      settings.group_meeting_weekday <= 6
        ? { group_meeting_weekday: settings.group_meeting_weekday }
        : {}),
      ...(groupMeetingTime ? { group_meeting_time: groupMeetingTime } : {}),
      ...(groupMeetingTimezone ? { group_meeting_timezone: groupMeetingTimezone } : {}),
      // Replaced wholesale rather than merged: the list is ordered and an admin removing a venue
      // has to be able to express that, which a merge cannot.
      ...(settings.venue_sources
        ? { venue_sources: normalizeVenueSources(settings.venue_sources) }
        : {}),
      // Replaced wholesale too, for the same reason: going back to a default has to be expressible,
      // and a merge could only ever add overrides. Validated above, so what lands here is exactly
      // what the admin sent.
      ...(settings.engagement_policy ? { engagement_policy: settings.engagement_policy } : {}),
      ...(typeof settings.activeness_enabled === "boolean"
        ? { activeness_enabled: settings.activeness_enabled }
        : {}),
      ...(typeof settings.one_on_one_folder_check_enabled === "boolean"
        ? { one_on_one_folder_check_enabled: settings.one_on_one_folder_check_enabled }
        : {}),
      // Replaced wholesale, like the venue list: taking somebody off has to be expressible.
      ...(activenessExemptIds ? { activeness_exempt_member_ids: activenessExemptIds } : {}),
      ...(typeof settings.public_channel_inactivity_enabled === "boolean"
        ? { public_channel_inactivity_enabled: settings.public_channel_inactivity_enabled }
        : {}),
      ...(settings.public_channel_inactivity_days !== undefined
        ? { public_channel_inactivity_days: settings.public_channel_inactivity_days }
        : {}),
      ...(inactivityExemptChannels
        ? { public_channel_inactivity_exempt_channels: inactivityExemptChannels }
        : {}),
      ...(typeof settings.ra_list_intake_enabled === "boolean"
        ? { ra_list_intake_enabled: settings.ra_list_intake_enabled }
        : {}),
      ...(typeof settings.ra_list_comment_replies_enabled === "boolean"
        ? { ra_list_comment_replies_enabled: settings.ra_list_comment_replies_enabled }
        : {}),
      ...(typeof settings.ra_list_resolve_comments === "boolean"
        ? { ra_list_resolve_comments: settings.ra_list_resolve_comments }
        : {}),
      updated_at: new Date().toISOString(),
    };
    if (activenessExemptIds?.length === 0) {
      delete next.activeness_exempt_member_ids;
    }
    if (inactivityExemptChannels?.length === 0) {
      delete next.public_channel_inactivity_exempt_channels;
    }
    if (settings.engagement_policy && Object.keys(settings.engagement_policy).length === 0) {
      delete next.engagement_policy;
    }
    if (settings.head_professor_member_id !== undefined && !headProfessorMemberId) {
      delete next.head_professor_member_id;
    }
    if (settings.lab_manager_member_id !== undefined && !labManagerMemberId) {
      delete next.lab_manager_member_id;
    }
    if (settings.applicant_sheet_id !== undefined && !applicantSheetId) {
      delete next.applicant_sheet_id;
    }
    if (settings.applicant_last_reviewed_at !== undefined && !applicantLastReviewedAt) {
      delete next.applicant_last_reviewed_at;
    }
    this.store.saveSettings(next);
    this.recordAudit({
      type: "settings.updated",
      details: {
        paper_escalation_business_days: next.paper_escalation_business_days,
        cv_recency_window_months: next.cv_recency_window_months,
        has_head_professor_member_id: Boolean(next.head_professor_member_id),
        has_lab_manager_member_id: Boolean(next.lab_manager_member_id),
        has_applicant_sheet_id: Boolean(next.applicant_sheet_id),
        // Which groups the lab has moved off the defaults: a change to who gets chased is the one
        // part of this row a member would ask about later.
        engagement_policy_groups: Object.keys(next.engagement_policy ?? {}),
        activeness_enabled: next.activeness_enabled === true,
        one_on_one_folder_check_enabled: next.one_on_one_folder_check_enabled === true,
        activeness_exempt_member_ids: next.activeness_exempt_member_ids ?? [],
        public_channel_inactivity_enabled: next.public_channel_inactivity_enabled === true,
        public_channel_inactivity_days:
          next.public_channel_inactivity_days ?? PUBLIC_CHANNEL_INACTIVITY_DEFAULT_DAYS,
        public_channel_inactivity_exempt_channels:
          next.public_channel_inactivity_exempt_channels ?? [],
        ra_list_intake_enabled: next.ra_list_intake_enabled === true,
        ra_list_comment_replies_enabled: next.ra_list_comment_replies_enabled === true,
        ra_list_resolve_comments: next.ra_list_resolve_comments === true,
        ...(next.applicant_last_reviewed_at
          ? { applicant_last_reviewed_at: next.applicant_last_reviewed_at }
          : {}),
      },
    });
    return { ok: true, status: 200, payload: next };
  }

  /** Validate and materialize a signup profile without writing it before approval commits. */
  prepareLabMember(member: AdminBotLabMemberInput): AdminBotServiceResponse<AdminBotLabMember> {
    if (this.store.getLabMember(member.id)) {
      return serviceError(409, "member already exists");
    }
    return this.upsertLabMember(member, {}, true);
  }

  /** Run the existing profile hooks only after a signup's member and credential commit together. */
  afterMemberCreated(member: AdminBotLabMember): void {
    this.afterLabMemberWritten(
      undefined,
      member,
      member,
      member.privilege_level,
      member.updated_at,
      {},
    );
  }

  /**
   * The one funnel every profile write goes through -- the member's own form, an admin, the
   * spreadsheet importer, the CV scan.
   *
   * `origin` is how the record learns which of those it was. It defaults to `import`, deliberately:
   * every caller that has not been taught to say is a script or a sweep, and the conservative
   * failure is to under-count adoption rather than to credit a member with a field a machine wrote.
   * Only the two routes that authenticate a human pass anything else.
   */
  upsertLabMember(
    member: AdminBotLabMemberInput,
    origin: AdminBotWriteOrigin = {},
    prepareOnly = false,
  ): AdminBotServiceResponse<AdminBotLabMember> {
    const retiredTarget = this.store.retiredMemberTarget(member.id);
    if (retiredTarget) {
      return serviceError(
        409,
        `member id "${member.id}" was retired by a merge into "${retiredTarget}"; reconcile the import source instead of recreating it`,
      );
    }
    if (Array.isArray(member.milestones)) {
      member = {
        ...member,
        milestones:
          reconcileDeadlineMilestones(member.milestones, this.deadlineReadModel(DEADLINE_VENUES)) ??
          [],
      };
    }
    member = normalizeMemberProfileValues(member);
    const existing = this.store.getLabMember(member.id);
    for (const field of ["joined_month", "graduated_month"] as const) {
      const value = member[field];
      // Full-record editors may resend legacy values. Preserve those until explicitly corrected.
      if (
        value !== undefined &&
        value !== "" &&
        value !== existing?.[field] &&
        (typeof value !== "string" || !/^[0-9]{4}-(0[1-9]|1[0-2])$/.test(value))
      ) {
        return serviceError(400, `${field} must be a valid year-month (YYYY-MM)`);
      }
    }
    const privilegeLevel =
      member.privilege_level ?? existing?.privilege_level ?? DEFAULT_MEMBER_PRIVILEGE_LEVEL;
    // Every writer comes through here (the editor, approvals, the importers), so the floor is held
    // here rather than per route: only a maintainer can grant the role back, and with none left the
    // recovery is a database edit.
    if (
      existing &&
      adminBotIsMaintainer(existing.privilege_level) &&
      !adminBotIsMaintainer(privilegeLevel) &&
      leavesNoMaintainer(this.store.listLabMembers(), {
        replacement: { ...existing, privilege_level: privilegeLevel },
      })
    ) {
      return serviceError(409, LAST_MAINTAINER_REFUSAL);
    }
    // This is a patch, not a replace: `stored` below is {...existing, ...member}, and callers send
    // only the fields they are changing. So a *required* field has to be checked against what will
    // actually be stored rather than against the patch -- an admin saving their schedule sends
    // `availability` and nothing else, and validating the patch alone read that as a member with no
    // name at all. Every other check in validateLabMember is already guarded on `!== undefined`, so
    // it still only inspects what this request actually sent.
    if (
      member.correspondence_email !== undefined &&
      member.correspondence_email !== existing?.correspondence_email
    ) {
      const correspondenceError = validateEmailFormat(
        member.correspondence_email,
        "correspondence email",
      );
      if (correspondenceError) {
        return serviceError(400, correspondenceError);
      }
      // A nudge toward a durable address, not an invariant: an alumnus may have nothing else. So
      // an admin setting it on purpose (origin.adminOverride) is let through; members and sweeps
      // are still refused.
      if (
        !origin.adminOverride &&
        adminBotIsPersonalCorrespondenceEmail(member.correspondence_email)
      ) {
        return serviceError(
          400,
          "Use an institutional or company email for correspondence, rather than a personal email address.",
        );
      }
    }
    for (const field of ["slack_email", "safe_eu_email", "safe_eu_forwarding_address"] as const) {
      const value = member[field];
      if (value === undefined) continue;
      const error = validateEmailFormat(
        value,
        {
          slack_email: "Slack email",
          safe_eu_email: "Safe.eu email",
          safe_eu_forwarding_address: "Safe.eu forwarding address",
        }[field],
      );
      if (error) return serviceError(400, error);
      const address = value.trim();
      if (field === "safe_eu_email" && address && !/@safe\.eu$/iu.test(address)) {
        return serviceError(400, "Use an @safe.eu address for the Safe.eu email.");
      }
      member = { ...member, [field]: address };
    }
    // Keep the recorded destination tied to its alias when a partial update replaces it.
    if (
      member.safe_eu_email !== undefined &&
      member.safe_eu_email.toLowerCase() !== existing?.safe_eu_email?.toLowerCase() &&
      member.safe_eu_forwarding_address === undefined
    ) {
      member = { ...member, safe_eu_forwarding_address: "" };
    }
    if (member.safe_eu_forwarding_address) {
      const alias = member.safe_eu_email ?? existing?.safe_eu_email;
      if (!alias || alias.toLowerCase() === member.safe_eu_forwarding_address.toLowerCase()) {
        return serviceError(400, "Enter an @safe.eu alias and a separate forwarding address.");
      }
    }
    const validation = validateLabMember(
      { ...member, name: member.name ?? existing?.name ?? "" },
      privilegeLevel,
      existing?.email,
      this.deadlineReadModel(DEADLINE_VENUES),
    );
    if (validation) {
      return serviceError(400, validation);
    }
    const now = new Date().toISOString();
    // The merged value, not the patch. A profile save carries only what it is changing, so
    // comparing the patch would read every save that omits `status` as a status change and re-open
    // the checklist on somebody editing their own timezone.
    const reopenReason = onboardingReopenReason(existing, {
      status: member.status ?? existing?.status,
      privilege_level: privilegeLevel,
    });
    const accessOverrides = member.access_overrides ?? existing?.access_overrides;
    const collaboratorSubgroup =
      privilegeLevel === "external_collaborator"
        ? (member.collaborator_subgroup ?? existing?.collaborator_subgroup)
        : undefined;
    const stored: AdminBotLabMember = {
      ...existing,
      ...member,
      privilege_level: privilegeLevel,
      ...(accessOverrides ? { access_overrides: accessOverrides } : {}),
      access: mergeAccessGrants(PRIVILEGE_ACCESS[privilegeLevel], accessOverrides),
      // Step text always comes from the current definitions; only the member's acknowledgements
      // survive, so editing a profile never resets their progress and never leaves them reading a
      // checklist frozen at the shape it had when they signed up.
      //
      // A change of standing is the exception. Somebody promoted from trial to full member has
      // already ticked a checklist that said something different to them at the time, and the two
      // steps that are *about* standing -- what compute they may request, what the lab expects of
      // them -- are re-asked. The clock restarts with them, so the follow-up chases the new cycle
      // rather than an account creation date years old.
      onboarding: resolveMemberOnboarding(existing?.onboarding, {
        ...(reopenReason ? { reopen: { reason: reopenReason, at: now } } : {}),
      }),
      created_at: existing?.created_at ?? now,
      updated_at: now,
      ...availabilityStamp(existing, member, now),
      // Stamped from `member` (the patch) rather than from `stored`: a patch carries only what this
      // request is changing, so spreading the whole merged record here would re-attribute every
      // field on the profile to whoever last saved any part of it.
      field_provenance: stampFieldProvenance({
        existing,
        next: member as Record<string, unknown>,
        source: origin.source ?? "import",
        at: now,
        ...(origin.actor ? { actor: origin.actor } : {}),
      }),
    };
    // Promoting someone out of external_collaborator drops the subgroup instead of letting a stale
    // one ride along on ...existing: the access matrix only means anything for external
    // collaborators, and a hidden value would come back if they were ever demoted again.
    if (collaboratorSubgroup) {
      stored.collaborator_subgroup = collaboratorSubgroup;
    } else {
      delete stored.collaborator_subgroup;
    }
    // An empty list clears the schedule outright; keeping [] would render as an empty
    // chart rather than "nothing recorded".
    if (stored.availability && stored.availability.length === 0) {
      delete stored.availability;
    }
    if (stored.time_off && stored.time_off.length === 0) {
      delete stored.time_off;
    }
    // Same reason for the note that goes with them: an emptied box means "nothing to explain", and
    // storing "" would leave admins reading a blank note as though something had been written.
    if (stored.availability_notes !== undefined && !stored.availability_notes.trim()) {
      delete stored.availability_notes;
    }
    reconcileMembershipHistory(existing, stored);
    if (prepareOnly) {
      return { ok: true, status: 200, payload: stored };
    }
    this.store.saveLabMember(stored);
    this.afterLabMemberWritten(existing, member, stored, privilegeLevel, now, origin);
    return { ok: true, status: 200, payload: stored };
  }

  private slidesWorkingGroupsTimer: ReturnType<typeof setTimeout> | undefined;
  private slidesWorkingGroupsRun:
    | Promise<AdminBotServiceResponse<SlidesWorkingGroupsSyncResult>>
    | undefined;

  /** The plan for the working-groups slide, without proposing anything: the admin preview. */
  async previewSlidesWorkingGroups(): Promise<AdminBotServiceResponse<SlidesWorkingGroupsPreview>> {
    const source = this.options.slidesWorkingGroups;
    if (!source) {
      return serviceError(503, "the working-groups slide is not configured");
    }
    try {
      return { ok: true, status: 200, payload: await planSlidesWorkingGroups(this.store, source) };
    } catch (error) {
      return serviceError(502, error instanceof Error ? error.message : String(error));
    }
  }

  /**
   * Plans the working-groups slide and proposes the change for an admin to approve.
   *
   * Overlapping callers -- the weekly cron, the profile-save trigger, an admin pressing apply --
   * share one run, so they cannot race each other into two proposals.
   */
  syncSlidesWorkingGroups(
    actor: string | undefined,
    trigger: "manual" | "schedule" | "member_change" = "manual",
  ): Promise<AdminBotServiceResponse<SlidesWorkingGroupsSyncResult>> {
    const source = this.options.slidesWorkingGroups;
    if (!source) {
      return Promise.resolve(serviceError(503, "the working-groups slide is not configured"));
    }
    if (!this.slidesWorkingGroupsRun) {
      this.slidesWorkingGroupsRun = proposeSlidesWorkingGroups(this, this.store, source, actor)
        .then((result): AdminBotServiceResponse<SlidesWorkingGroupsSyncResult> => {
          this.recordAudit({
            type: "slides.working_groups_planned",
            ...(actor ? { actor } : {}),
            ...(result.proposal ? { action_id: result.proposal.id } : {}),
            details: {
              trigger,
              changed: result.changed,
              reused: result.reused,
              superseded: result.superseded.length,
              applied: Boolean(result.applied),
              groups: result.groups.map((group) => `${group.group}:${group.status}`).join(","),
            },
          });
          return { ok: true, status: 200, payload: result };
        })
        .catch((error: unknown) => {
          const message = error instanceof Error ? error.message : String(error);
          this.recordAudit({
            type: "slides.working_groups_failed",
            ...(actor ? { actor } : {}),
            details: { trigger, error: message },
          });
          return serviceError<SlidesWorkingGroupsSyncResult>(502, message);
        })
        .finally(() => {
          this.slidesWorkingGroupsRun = undefined;
        });
    }
    return this.slidesWorkingGroupsRun;
  }

  private readonly oneOnOneFolderTimers = new Map<string, ReturnType<typeof setTimeout>>();

  /**
   * The 1:1 folder check for every current full member, or for `memberIds`. A preview unless
   * `live` and the lab setting are both on; see service.one-on-one-folders.ts.
   */
  async checkOneOnOneFolders(options: {
    actor: string;
    live: boolean;
    memberIds?: readonly string[];
  }): Promise<AdminBotServiceResponse<OneOnOneFolderRunResult>> {
    const reader = this.options.oneOnOneFolderReader;
    if (!reader) {
      return serviceError(503, "no Google Drive reader is configured for the 1:1 folder check");
    }
    const result = await runOneOnOneFolderCheck(this, this.store, { ...options, reader });
    return { ok: true, status: 200, payload: result };
  }

  private scheduleOneOnOneFolderCheck(memberId: string): void {
    if (!this.options.oneOnOneFolderReader) {
      return;
    }
    if (this.resolveSettings().one_on_one_folder_check_enabled !== true) {
      return;
    }
    const pending = this.oneOnOneFolderTimers.get(memberId);
    if (pending) {
      clearTimeout(pending);
    }
    // A few minutes' grace: somebody who has just pasted the link is often still sharing the
    // folder in the other tab, and a nudge for a step they are halfway through is noise.
    const timer = setTimeout(
      () => {
        this.oneOnOneFolderTimers.delete(memberId);
        void this.checkOneOnOneFolders({
          actor: ONE_ON_ONE_FOLDER_POLICY_APPROVER,
          live: true,
          memberIds: [memberId],
        }).catch(() => {
          // Each step that lands or fails is audited inside the run, and the daily job retries; a
          // profile save that finished minutes ago has nobody to tell.
        });
      },
      this.options.oneOnOneFolderCheckDelayMs ?? 5 * 60_000,
    );
    timer.unref?.();
    this.oneOnOneFolderTimers.set(memberId, timer);
  }

  private scheduleSlidesWorkingGroupsSync(): void {
    const source = this.options.slidesWorkingGroups;
    if (!source) {
      return;
    }
    if (this.slidesWorkingGroupsTimer) {
      clearTimeout(this.slidesWorkingGroupsTimer);
    }
    this.slidesWorkingGroupsTimer = setTimeout(() => {
      this.slidesWorkingGroupsTimer = undefined;
      // Failures are audited inside the run; nothing here can usefully rethrow to a save that
      // finished a minute ago.
      void this.syncSlidesWorkingGroups(undefined, "member_change");
    }, source.debounceMs ?? 60_000);
    // A pending slide sync must never keep a CLI or a test process alive.
    this.slidesWorkingGroupsTimer.unref?.();
  }

  private calendarMembershipCleanup: ReturnType<typeof syncCalendarMembership> | undefined;

  syncLabCalendarMembership(
    calendarId: string,
    read: CalendarMembershipReader,
    readAccess: CalendarAccessReader,
  ) {
    if (!this.calendarMembershipCleanup) {
      this.calendarMembershipCleanup = syncCalendarMembership(
        this,
        this.store,
        calendarId,
        read,
        readAccess,
      ).finally(() => {
        this.calendarMembershipCleanup = undefined;
      });
    }
    return this.calendarMembershipCleanup;
  }

  private localLunchInvites: ReturnType<typeof inviteLocalLunches> | undefined;

  syncLocalLunchInvites(calendarId: string, read: CalendarEventsReader) {
    if (!this.localLunchInvites) {
      this.localLunchInvites = inviteLocalLunches(this, this.store, calendarId, read).finally(
        () => {
          this.localLunchInvites = undefined;
        },
      );
    }
    return this.localLunchInvites;
  }

  private activeChannelCleanup: ReturnType<typeof enforceActiveChannels> | undefined;

  syncActiveChannels(read: ActiveChannelReader) {
    // Overlapping cron/manual requests share a pass, rather than creating duplicate proposals.
    if (!this.activeChannelCleanup) {
      this.activeChannelCleanup = enforceActiveChannels(this, this.store, read).finally(() => {
        this.activeChannelCleanup = undefined;
      });
    }
    return this.activeChannelCleanup;
  }

  private publicChannelInactivity = new Map<
    "live" | "preview",
    ReturnType<typeof runPublicChannelInactivitySweep>
  >();

  /**
   * The daily public-channel inactivity sweep (workflows/members/public-channel-inactivity.ts).
   * Overlapping runs of the same mode share one pass, so two live runs cannot both remove and
   * notify the same person; a preview never borrows a live run's answer, or the reverse.
   */
  runPublicChannelInactivity(
    read: PublicChannelInactivityReader,
    options: { live?: boolean; preview?: boolean; piApproverIds?: readonly string[] },
  ) {
    const mode = options.live === true ? "live" : "preview";
    let run = this.publicChannelInactivity.get(mode);
    if (!run) {
      run = runPublicChannelInactivitySweep(this, this.store, read, options).finally(() => {
        this.publicChannelInactivity.delete(mode);
      });
      this.publicChannelInactivity.set(mode, run);
    }
    return run;
  }

  private slackRosterSync: ReturnType<typeof runSlackRosterSync> | undefined;

  /**
   * The daily Slack roster sync (workflows/members/slack-roster-sync.ts). Overlapping cron and
   * manual runs share one pass, so two of them cannot both create the same new member.
   */
  syncSlackRoster(read: SlackDirectoryReader, options: SlackRosterSyncOptions) {
    if (!this.slackRosterSync) {
      this.slackRosterSync = runSlackRosterSync(
        {
          listLabMembers: () => this.store.listLabMembers(),
          listProposalsByType: (type) => this.store.listProposalsByType(type),
          upsertLabMember: (member, origin) => this.upsertLabMember(member, origin),
          createProposal: (proposal) => this.createProposal(proposal),
          recordAudit: (event) => this.recordAudit(event),
        },
        read,
        options,
      ).finally(() => {
        this.slackRosterSync = undefined;
      });
    }
    return this.slackRosterSync;
  }

  private externalSlackPhotos: ReturnType<typeof runExternalSlackPhotoSync> | undefined;

  /**
   * The quarterly photo refresh for Slack Connect members, whom the daily roster sync cannot see
   * (workflows/members/external-slack-photos.ts). Overlapping runs share one pass.
   */
  syncExternalSlackPhotos(read: ExternalSlackUserReader, options: ExternalSlackPhotoOptions) {
    if (!this.externalSlackPhotos) {
      this.externalSlackPhotos = runExternalSlackPhotoSync(
        {
          listLabMembers: () => this.store.listLabMembers(),
          upsertLabMember: (member, origin) => this.upsertLabMember(member, origin),
          recordAudit: (event) => this.recordAudit(event),
        },
        read,
        options,
      ).finally(() => {
        this.externalSlackPhotos = undefined;
      });
    }
    return this.externalSlackPhotos;
  }

  /**
   * A member who changes their Calendar email (or adds a Gmail) gets the lab calendar on that
   * account now, rather than at the Sunday sync. Gaining eligibility is the member-type change's
   * job, so this only covers somebody who was eligible before and after the save.
   */
  private shareLabCalendarWithNewAddress(
    existing: AdminBotLabMember | undefined,
    stored: AdminBotLabMember,
  ): void {
    if (!existing || !isActiveChannelEligible(existing) || !isActiveChannelEligible(stored)) {
      return;
    }
    const email = adminBotCalendarShareEmail(stored);
    if (!email || email.toLowerCase() === adminBotCalendarShareEmail(existing).toLowerCase()) {
      return;
    }
    void grantLabCalendarAccess(
      this,
      stored,
      email,
      `calendar-share:${stored.id}:${email.toLowerCase()}`,
    ).catch(() => {
      // The typed proposal retains the failure, and the Sunday sync retries; never fail the save.
    });
  }

  private inviteLinkedMemberToActiveChannels(member: AdminBotLabMember): void {
    const userId = member.slack_user_id?.trim();
    if (!userId || !/^[UW][A-Z0-9]+$/u.test(userId) || !isActiveChannelEligible(member)) {
      return;
    }
    for (const channel of ADMINBOT_ACTIVE_CHANNELS) {
      const lastRemoval = this.store
        .listProposalsByType("slack.remove_from_channel")
        .filter((proposal) => {
          const payload = proposal.proposed_payload as Record<string, unknown> | undefined;
          return (
            proposal.status === "executed" &&
            payload?.channel === channel &&
            payload.user_id === userId
          );
        })
        .toSorted((left, right) => left.updated_at.localeCompare(right.updated_at))
        .at(-1);
      // A successful removal supersedes the cached channel list. Each removal starts a new
      // invitation cycle, while repeated directory passes within that cycle still deduplicate.
      if (
        !lastRemoval &&
        member.slack_channels?.some((name) => name.replace(/^#/u, "").toLowerCase() === channel)
      ) {
        continue;
      }
      const key = `active-channel-link:${member.id}:${userId}:${channel}${lastRemoval ? `:after:${lastRemoval.id}` : ""}`;
      const previous = this.store
        .listProposalsByType("slack.invite_to_channel")
        .find((proposal) => proposal.idempotency_key === key);
      if (previous?.status === "executed" || previous?.status === "rejected") {
        continue;
      }
      // A reused proposal skips createProposal's check, so it is asked here before re-executing.
      if (previous && this.slackInviteBlock(previous)) {
        continue;
      }
      const proposed = previous
        ? { ok: true as const, payload: previous }
        : this.createProposal({
            type: "slack.invite_to_channel",
            summary: `Add ${member.name} to #${channel} (linked Slack account)`,
            target: {
              service: "slack",
              channel: "slack",
              target: channel,
              recipientMemberId: member.id,
            },
            proposed_payload: { channel, user_id: userId },
            idempotency_key: key,
            undo_plan: "An admin can remove the member from the channel.",
          });
      if (proposed.ok) {
        void this.execute(proposed.payload.id, { dry_run: false, idempotency_key: key }).catch(
          () => {
            // The typed proposal retains the failure for review; never fail the profile save.
          },
        );
      }
    }
  }

  private afterLabMemberWritten(
    existing: AdminBotLabMember | undefined,
    member: AdminBotLabMemberInput,
    stored: AdminBotLabMember,
    privilegeLevel: AdminBotPrivilegeLevel,
    now: string,
    origin: AdminBotWriteOrigin,
  ): void {
    this.clearResolvedProfileNotifications(stored);
    if (existing && stored.slack_user_id?.trim() !== existing.slack_user_id?.trim()) {
      this.inviteLinkedMemberToActiveChannels(stored);
    }
    this.shareLabCalendarWithNewAddress(existing, stored);
    // Same patch, same rules, same instant as the provenance stamp above -- see
    // changedProfileFields for why these two must not drift. Provenance keeps the latest writer
    // per field; this keeps every writer, which is the half that survives a bulk re-import.
    // Only when somebody is behind it. This used to fall back to `stored.id`, which recorded the
    // roster importer's whole-file pass as the member editing their own profile -- the exact
    // conflation the actor/subject split exists to prevent, and one that reads back as adoption in
    // any feed built on this table. Nothing is lost by skipping: `field_provenance` above keeps
    // the import's stamp per field, which is where "when was this last touched, and by what kind
    // of writer" is answered. This log answers "who did it", and an import is not a who.
    if (origin.actor) {
      this.recordUpdateEvents({
        subject: "profile",
        slotIds: changedProfileFields(existing, member as Record<string, unknown>).map(
          profileSlotId,
        ),
        memberId: origin.actor,
        subjectMemberId: stored.id,
        source: origin.source ?? "import",
        at: now,
      });
    }
    // One hook covers every path that edits a profile — the member's own form, an admin, the
    // roster importer — because they all land here. Recording it at the three call sites instead
    // is how one of them ends up forgotten.
    const moved = selfReportedChange(existing, stored);
    if (moved) {
      this.recordMemberLocation({
        memberId: stored.id,
        source: "self_reported",
        raw: moved.raw,
        ...(moved.timezone ? { timezone: moved.timezone } : {}),
      });
    }
    reconcileBirthdayEvent(this.calendarProposalDeps, stored);
    // And for the working-groups slide: a new member, or one whose themes or photo changed, is a
    // slide that no longer matches. Debounced and fire-and-forget -- a save must not wait on
    // Google, and a roster import of 150 rows should become one plan, not 150.
    if (affectsWorkingGroupsSlide(existing, stored)) {
      this.scheduleSlidesWorkingGroupsSync();
    }
    // A new or changed 1:1 folder link is checked soon after, rather than at the next daily run, so
    // a member hears about a wrong name or missing access while the folder is still on their mind.
    const folderUrl = stored.one_on_one_folder_url?.trim();
    if (folderUrl && folderUrl !== existing?.one_on_one_folder_url?.trim()) {
      this.scheduleOneOnOneFolderCheck(stored.id);
    }
    // The same hook again, for theme membership. This is what makes onboarding automatic: a new
    // member describing their research is a profile write, so the channels they belong in are
    // proposed the moment they say what they work on, rather than waiting for a sweep.
    //
    // Only on a *gain*. Re-saving a profile, or dropping a topic, proposes nothing -- and losing a
    // theme deliberately does not remove anybody, because leaving a room somebody has been talking
    // in for a month is not a conclusion to draw from an edited interests field.
    if (isThemeMeetingEligible(stored)) {
      const before = new Set(existing ? memberThemeIds(existing) : []);
      if (memberThemeIds(stored).some((theme) => !before.has(theme))) {
        this.proposeThemeChannelInvites(stored);
      }
    }
    this.recordAudit({
      // The account that typed this, not the account it is about. These used to be the same field:
      // the event stamped the subject as the actor, so an admin correcting somebody else's record
      // landed on that member's row and read back as them editing their own profile. It is the
      // same conflation `field_provenance` exists to resolve, and it is what made the Activity
      // column credit profile edits to members who had never signed in.
      //
      // The importer has no actor, so it still falls back to the subject -- which is what
      // bulkMemberWriteSeconds needs to keep recognising a whole-roster pass.
      type: "lab_member.upserted",
      actor: origin.actor ?? member.id,
      details: {
        privilege_level: privilegeLevel,
        // Now that `actor` means "who changed it", the subject needs somewhere of its own to live;
        // without this an admin edit would say who typed but not whose record it was.
        member_id: stored.id,
        source: origin.source ?? "import",
      },
    });
  }

  /**
   * The publication digest for a date range: what would be sent, and what would not.
   *
   * A preview and the send read the same function, so the tab cannot show one list and the email
   * carry another. `excluded` is returned in full rather than counted, because the honest answer
   * to "why is this digest so short" is almost always a list of titles with no date on them --
   * see workflows/papers/publication-list.ts for why the roster's acceptance fields cannot be the
   * date and the arXiv id is.
   */
  collectPublicationMailing(params: {
    fromIso: string;
    toIso: string;
    /** Compose by acceptance at this venue instead of by date. The range is then ignored. */
    venue?: string;
  }): AdminBotServiceResponse<{
    from: string;
    to: string;
    venue?: string;
    venues: VenueOption[];
    publications: Publication[];
    excluded: PublicationExclusion[];
    undated_count: number;
    pending_count: number;
    subject: string;
    body: string;
  }> {
    const papers = this.store.listPapers();
    const venues = collectVenues(papers);
    const requested = params.venue?.trim() ?? "";
    const wanted = venueKey(requested);
    // Resolved against the records so the email names the venue the way the papers spell it --
    // an admin who typed "iclr 2027" should not have that casing turn up in a sent subject line.
    const venue = wanted ? venues.find((option) => option.key === wanted)?.label : undefined;
    if (wanted && !venue) {
      return serviceError(404, `no paper in our records names the venue "${requested}"`);
    }
    // The range still has to parse in venue mode, because it is what the payload echoes back and
    // the tab keeps showing; it just does not select anything.
    const fromIso = params.fromIso.trim();
    const toIso = params.toIso.trim();
    if (!ISO_DAY_RE.test(fromIso) || !ISO_DAY_RE.test(toIso)) {
      return serviceError(400, "from and to must be YYYY-MM-DD dates");
    }
    if (fromIso > toIso) {
      return serviceError(400, "from must not be after to");
    }
    const { included, excluded } = selectPublications({
      papers,
      fromIso,
      toIso,
      ...(venue ? { venue } : {}),
    });
    const undatedCount = excluded.filter((entry) => entry.reason === "no_date").length;
    const pendingCount = excluded.filter((entry) => entry.reason === "not_accepted").length;
    const digest = renderPublicationDigest({
      publications: included,
      undatedCount,
      fromIso,
      toIso,
      ...(venue ? { venue, pendingCount } : {}),
    });
    return {
      ok: true,
      status: 200,
      payload: {
        from: fromIso,
        to: toIso,
        ...(venue ? { venue } : {}),
        venues,
        publications: included,
        excluded,
        undated_count: undatedCount,
        pending_count: pendingCount,
        subject: digest.subject,
        body: digest.body,
      },
    };
  }

  /**
   * Research outreach for the papers accepted at one venue: a draft per institute outlet.
   *
   * Like the digest above, the preview and the send both read this, so what an admin read is what
   * is mailed. Without a venue it returns the venue options and the acceptance rows alone, which
   * is what the tab needs before anybody has picked one.
   */
  collectPaperOutreach(params: {
    venue?: string;
    config: OutreachConfig;
  }): AdminBotServiceResponse<{
    venue?: string;
    venues: VenueOption[];
    paper_count: number;
    /** The venue's accepted papers, with the one sentence each newsletter draft borrows. */
    papers: Array<{ id: string; title: string; summary: string }>;
    drafts: OutreachDraft[];
    acceptance_rows: AcceptanceRow[];
    config_error?: string;
  }> {
    const papers = this.store.listPapers();
    const venues = collectVenues(papers);
    const requested = params.venue?.trim() ?? "";
    const wanted = venueKey(requested);
    const venue = wanted ? venues.find((option) => option.key === wanted)?.label : undefined;
    if (wanted && !venue) {
      return serviceError(404, `no paper in our records names the venue "${requested}"`);
    }
    const piMemberId = this.headProfessorMemberId();
    const now = new Date();
    const reportEmail = this.store.getSettings()?.papers_submission_report_email?.trim();
    const cameraReadyIso = venue
      ? cameraReadyDeadline(venue, this.deadlineReadModel(DEADLINE_VENUES), now)
      : undefined;
    const plan = venue
      ? composeOutreach({
          papers,
          roster: this.store.listLabMembers(),
          ...(piMemberId ? { piMemberId } : {}),
          venue,
          config: params.config,
          ...(reportEmail ? { submissionReportEmail: reportEmail } : {}),
          ...(cameraReadyIso ? { cameraReadyIso } : {}),
          now,
        })
      : undefined;
    return {
      ok: true,
      status: 200,
      payload: {
        ...(venue ? { venue } : {}),
        venues,
        paper_count: plan?.papers.length ?? 0,
        papers: (plan?.papers ?? []).map((paper) => ({
          id: paper.id,
          title: paper.title,
          summary: paper.summary ?? "",
        })),
        drafts: plan?.drafts ?? [],
        acceptance_rows: acceptanceRows(papers),
        ...(params.config.error ? { config_error: params.config.error } : {}),
      },
    };
  }

  /**
   * The one sentence the newsletter drafts say about a paper. Blank clears it.
   *
   * Its own write rather than a whole-record save: the outreach page holds a title and a sentence,
   * not the record, and a read-modify-write from there could put back a field somebody else has
   * just changed.
   */
  setPaperOutreachSummary(
    paperId: string,
    summary: string,
    origin: AdminBotWriteOrigin,
  ): AdminBotServiceResponse<{ paper_id: string; summary: string }> {
    const existing = this.store.getPaper(paperId);
    if (!existing) {
      return serviceError(404, "paper not found");
    }
    const clean = normalizeOutreachSummary(summary);
    if (clean.length > OUTREACH_SUMMARY_MAX) {
      return serviceError(
        400,
        `a summary is one sentence: at most ${OUTREACH_SUMMARY_MAX} characters`,
      );
    }
    const saved = this.upsertPaper({ ...existing, artifacts: { outreach_summary: clean } }, origin);
    return saved.ok
      ? { ok: true, status: 200, payload: { paper_id: paperId, summary: clean } }
      : saved;
  }

  listMemberRoster(query: MemberRosterQuery, meetingMembers?: ReadonlySet<string>) {
    // Rows, facets, options and order depend only on the members and papers tables, so they are
    // built once per change to either; a request only filters and slices. Rows carry no
    // milestones (memberRosterOmittedFields), so memberView has no deadlines to reconcile.
    const index = this.readModels.get(
      "member-roster-index",
      this.store.rowVersion?.(["adminbot_lab_members", "adminbot_papers"]),
      () => buildMemberRosterIndex(this.store.listLabMembers(), this.allPapersSnapshot()),
    );
    const page = selectMemberRosterPage(index, query, meetingMembers);
    const { badgesById, assignmentsByMember } = this.rosterBadgeViews(
      page.members.map((member) => member.id),
    );
    return {
      ...page,
      members: page.members.map((member) =>
        this.memberView(
          member,
          this.assignedBadgesFor(member.id, assignmentsByMember.get(member.id) ?? [], badgesById),
        ),
      ),
    };
  }

  listLabMembers<P extends AdminBotListPage | undefined = undefined>(
    page?: P,
  ): AdminBotServiceResponse<{
    members: P extends AdminBotListPage ? AdminBotLabMemberSummary[] : AdminBotLabMemberView[];
    total?: number;
    limit?: number;
    offset?: number;
  }> {
    const rows = this.store.listLabMembers(page);
    const members = page ? rows.map(summarizeLabMember) : rows;
    const { badgesById, assignmentsByMember } = this.rosterBadgeViews(
      page ? members.map((member) => member.id) : undefined,
    );
    const deadlines = members.some((member) => member.milestones?.length)
      ? this.deadlineReadModel(DEADLINE_VENUES)
      : undefined;
    const assigned = (memberId: string) =>
      this.assignedBadgesFor(memberId, assignmentsByMember.get(memberId) ?? [], badgesById);
    return {
      ok: true,
      status: 200,
      payload: {
        members: members.map((m) => this.memberView(m, assigned(m.id), deadlines)) as never,
        ...(page
          ? { total: this.store.countLabMembers(page.q), limit: page.limit, offset: page.offset }
          : {}),
      },
    };
  }

  listLabMemberSummaries(selfId?: string): AdminBotServiceResponse<{
    members: Array<AdminBotLabMemberSummary & { assigned_badges?: AdminBotAssignedBadge[] }>;
    self?: AdminBotLabMemberView;
  }> {
    // ponytail: This still materializes the whole roster. Replace it with per-tab reads before
    // relying on this dashboard at 10,000 members or high concurrent traffic.
    const members = this.store.listLabMemberSummaries();
    const self = selfId ? this.store.getLabMember(selfId) : undefined;
    const { badgesById, assignmentsByMember } = this.rosterBadgeViews();
    const deadlines = members.some((member) => member.milestones?.length)
      ? this.deadlineReadModel(DEADLINE_VENUES)
      : undefined;
    const assigned = (memberId: string) =>
      this.assignedBadgesFor(memberId, assignmentsByMember.get(memberId) ?? [], badgesById);
    return {
      ok: true,
      status: 200,
      payload: {
        members: members.map((member) => this.memberView(member, assigned(member.id), deadlines)),
        ...(self ? { self: this.memberView(self, assigned(self.id), deadlines) } : {}),
      },
    };
  }

  getLabMemberView(memberId: string): AdminBotServiceResponse<{ member: AdminBotLabMemberView }> {
    const member = this.store.getLabMember(memberId);
    if (!member) {
      return { ok: false, status: 404, error: { message: "member not found" } };
    }
    return {
      ok: true,
      status: 200,
      payload: { member: this.memberView(member, this.assignedBadgesFor(member.id)) },
    };
  }

  listActiveCollaboratorSchedules(viewerId: string): AdminBotServiceResponse<{
    members: Pick<
      AdminBotLabMember,
      "id" | "name" | "hours_per_week" | "availability" | "time_off"
    >[];
  }> {
    if (!this.store.getLabMember(viewerId)) {
      return { ok: false, status: 404, error: { message: "member not found" } };
    }
    const ids = this.activeCoauthorIndex().get(viewerId) ?? new Set<string>();
    const members = [...ids]
      .flatMap((id) => {
        const member = this.store.getLabMember(id);
        if (!member) {
          return [];
        }
        return [
          {
            id: member.id,
            name: member.name,
            hours_per_week: member.hours_per_week,
            availability: (member.availability ?? []).map(
              ({ start, end, project, hours_per_week }) => ({
                start,
                end,
                project,
                hours_per_week,
              }),
            ),
            time_off: (member.time_off ?? []).map(
              ({ start, end, kind, availability, hours_per_week }) => ({
                start,
                end,
                kind,
                availability,
                hours_per_week,
              }),
            ),
          },
        ];
      })
      .toSorted((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    return { ok: true, status: 200, payload: { members } };
  }

  /**
   * Linked author -> the other linked authors on their papers that still have slots to fill.
   *
   * One build for every viewer, kept until a paper, slot or draft changes. Asking per viewer was a
   * json_each scan of every paper's payload plus two queries per matching paper, on each load of
   * the Time & Availability tab.
   */
  private activeCoauthorIndex(): Map<string, Set<string>> {
    return this.readModels.get(
      "active-coauthors",
      this.store.rowVersion?.([
        "adminbot_papers",
        "adminbot_paper_slots",
        "adminbot_paper_social_drafts",
      ]),
      () =>
        this.withPaperTables(() => {
          const index = new Map<string, Set<string>>();
          for (const paper of this.allPapersSnapshot()) {
            const linked = [
              ...new Set(
                (paper.author_links ?? []).flatMap((author) =>
                  author.member_id ? [author.member_id] : [],
                ),
              ),
            ];
            if (linked.length < 2) {
              continue;
            }
            const progress = paperSlotProgress(
              paper.id,
              this.paperRows().listPaperSlots(paper.id),
              this.paperRows().listSocialDrafts(paper.id),
            );
            if (progress.provided >= progress.total) {
              continue;
            }
            for (const memberId of linked) {
              const others = index.get(memberId) ?? new Set<string>();
              for (const other of linked) {
                if (other !== memberId) {
                  others.add(other);
                }
              }
              index.set(memberId, others);
            }
          }
          return index;
        }),
    );
  }

  listBadgeDefinitions(): AdminBotServiceResponse<{ badges: AdminBotBadgeDefinition[] }> {
    return { ok: true, status: 200, payload: { badges: this.store.listBadgeDefinitions() } };
  }

  createBadgeDefinition(
    input: AdminBotBadgeDefinitionInput,
    actor: string,
  ): AdminBotServiceResponse<{ badge: AdminBotBadgeDefinition }> {
    return this.saveBadgeDefinition(input, actor);
  }

  updateBadgeDefinition(
    badgeId: string,
    input: Partial<AdminBotBadgeDefinitionInput>,
    actor: string,
  ): AdminBotServiceResponse<{ badge: AdminBotBadgeDefinition }> {
    const existing = this.store.getBadgeDefinition(badgeId);
    if (!existing) {
      return serviceError(404, "badge not found");
    }
    return this.saveBadgeDefinition({ ...existing, ...input, id: badgeId }, actor, existing);
  }

  private saveBadgeDefinition(
    input: AdminBotBadgeDefinitionInput,
    actor: string,
    existing?: AdminBotBadgeDefinition,
  ): AdminBotServiceResponse<{ badge: AdminBotBadgeDefinition }> {
    const badgeId = existing?.id ?? input.id?.trim() ?? `badge_${randomUUID()}`;
    const category = input.category?.trim() ?? "";
    const name = input.name?.trim() ?? "";
    const description = input.description?.trim() ?? "";
    const tier = input.tier?.trim() || undefined;
    const criteriaUrl = input.criteria_url?.trim() || undefined;
    if (!category) {
      return serviceError(400, "badge category is required");
    }
    if (category.length > ADMINBOT_BADGE_CATEGORY_MAX) {
      return serviceError(
        400,
        `badge category cannot exceed ${ADMINBOT_BADGE_CATEGORY_MAX} characters`,
      );
    }
    if (!name) {
      return serviceError(400, "badge name is required");
    }
    const nameError = validateLabel(name, "badge name");
    if (nameError) {
      return serviceError(400, nameError);
    }
    if (tier) {
      const tierError = validateLabel(tier, "badge tier");
      if (tierError) {
        return serviceError(400, tierError);
      }
    }
    if (!description) {
      return serviceError(400, "badge description is required");
    }
    if (description.includes("\n") || description.includes("\r")) {
      return serviceError(400, "badge description must be a single line");
    }
    if (description.length > ADMINBOT_BADGE_DESCRIPTION_MAX) {
      return serviceError(
        400,
        `badge description cannot exceed ${ADMINBOT_BADGE_DESCRIPTION_MAX} characters`,
      );
    }
    const criteriaError = validateExternalLink(criteriaUrl, "badge criteria");
    if (criteriaError) {
      return serviceError(400, criteriaError);
    }
    const now = new Date().toISOString();
    const familyKey =
      existing?.family_key ??
      input.family_key?.trim() ??
      this.findExistingBadgeFamilyKey(category, name) ??
      normalizeBadgeFamilyKey(category, name);
    const duplicate = this.store
      .listBadgeDefinitions()
      .find(
        (badge) =>
          badge.id !== badgeId &&
          badge.family_key === familyKey &&
          (badge.tier?.trim().toLowerCase() ?? "") === (tier?.trim().toLowerCase() ?? ""),
      );
    if (duplicate) {
      return serviceError(409, "badge tier already exists in this badge family");
    }
    const badge: AdminBotBadgeDefinition = {
      id: badgeId,
      category,
      name,
      description,
      ...(criteriaUrl ? { criteria_url: criteriaUrl } : {}),
      ...(tier ? { tier } : {}),
      family_key: familyKey,
      sort_order: input.sort_order ?? existing?.sort_order ?? 0,
      created_at: existing?.created_at ?? now,
      updated_at: now,
    };
    this.store.saveBadgeDefinition(badge);
    this.recordAudit({
      type: "badge.definition_saved",
      actor,
      details: { badge_id: badge.id, family_key: badge.family_key },
    });
    return { ok: true, status: 200, payload: { badge } };
  }

  assignBadge(
    memberId: string,
    badgeId: string,
    actor: string,
    evidenceInput?: string,
    countInput?: unknown,
  ): AdminBotServiceResponse<{ assignment: AdminBotAssignedBadge }> {
    if (
      countInput !== undefined &&
      (typeof countInput !== "number" || !Number.isSafeInteger(countInput) || countInput < 1)
    ) {
      return serviceError(400, "badge count must be a positive safe integer");
    }
    const member = this.store.getLabMember(memberId);
    if (!member) {
      return serviceError(404, "member not found");
    }
    const badge = this.store.getBadgeDefinition(badgeId);
    if (!badge) {
      return serviceError(404, "badge not found");
    }
    const pending = this.store
      .listBadgeNominations({ memberId, status: "pending" })
      .find((nomination) => nomination.family_key === badge.family_key);
    if (pending) {
      return serviceError(409, "decide the pending nomination for this badge family first");
    }
    const evidence = evidenceInput?.trim();
    if (evidence && evidence.length > ADMINBOT_BADGE_EVIDENCE_MAX) {
      return serviceError(
        400,
        `badge evidence cannot exceed ${ADMINBOT_BADGE_EVIDENCE_MAX} characters`,
      );
    }
    const now = new Date().toISOString();
    this.store.saveBadgeAssignment({
      member_id: memberId,
      badge_id: badge.id,
      family_key: badge.family_key,
      awarded_at: now,
      awarded_by: actor,
      source: "admin",
      count:
        (countInput as number | undefined) ??
        this.store.listBadgeAssignments(memberId).find((entry) => entry.badge_id === badge.id)
          ?.count ??
        1,
      ...(evidence ? { evidence } : {}),
    });
    const assignment = this.assignedBadgesFor(memberId).find(
      (entry) => entry.badge_id === badge.id,
    );
    this.recordAudit({
      type: "badge.assigned",
      actor,
      details: {
        member_id: memberId,
        badge_id: badge.id,
        family_key: badge.family_key,
        count: assignment?.count ?? 1,
      },
    });
    if (!assignment) {
      return serviceError(500, "badge assignment could not be read back");
    }
    return { ok: true, status: 200, payload: { assignment } };
  }

  removeBadge(
    memberId: string,
    badgeId: string,
    actor: string,
  ): AdminBotServiceResponse<{ removed: boolean }> {
    const badge = this.store.getBadgeDefinition(badgeId);
    if (!badge) {
      return serviceError(404, "badge not found");
    }
    const removed = this.store.deleteBadgeAssignment(memberId, badgeId);
    if (!removed) {
      return serviceError(404, "badge assignment not found");
    }
    this.recordAudit({
      type: "badge.removed",
      actor,
      details: { member_id: memberId, badge_id: badgeId, family_key: badge.family_key },
    });
    return { ok: true, status: 200, payload: { removed: true } };
  }

  listBadgeNominations(
    params: {
      memberId?: string;
      /** Both directions for one member: proposed for them, and proposed by them. */
      involvingMemberId?: string;
      nominatedBy?: string;
      status?: AdminBotBadgeNominationStatus;
    } = {},
  ): AdminBotServiceResponse<{ nominations: AdminBotBadgeNominationView[] }> {
    const nominations = this.store
      .listBadgeNominations(params)
      .map((nomination) => this.badgeNominationView(nomination))
      .filter((nomination): nomination is AdminBotBadgeNominationView => Boolean(nomination));
    return { ok: true, status: 200, payload: { nominations } };
  }

  /**
   * Put a badge forward, for yourself or for somebody else.
   *
   * `actorId` is the signed-in caller and `input.member_id` is who the badge would go to. They are
   * separate because most of what these badges recognise is not something the person who did it is
   * well placed to write up: the colleague who found the bug in your paper, the person who wired
   * up the eval pipeline everyone now uses. A board only its subjects may nominate to systematically
   * under-counts exactly the contributions it exists to make visible.
   *
   * The nominator is taken from the session, never from the body, so nobody can file a nomination
   * under someone else's name. Everything the self-nomination path checked still holds and is now
   * checked against the *subject*: no second badge in a family they already hold, no second pending
   * nomination in a family already queued for them. Evidence stays required, and it matters more
   * here than it did before -- an admin deciding a nomination about a third party has nothing else
   * to go on.
   */
  submitBadgeNomination(
    actorId: string,
    input: { badge_id: string; member_id?: string; evidence?: string },
  ): AdminBotServiceResponse<{ nomination: AdminBotBadgeNominationView }> {
    const actor = this.store.getLabMember(actorId);
    if (!actor) {
      return serviceError(404, "member not found");
    }
    const memberId = input.member_id?.trim() || actorId;
    const member = memberId === actorId ? actor : this.store.getLabMember(memberId);
    if (!member) {
      return serviceError(404, "nominated member not found");
    }
    const badgeId = input.badge_id?.trim() ?? "";
    if (!badgeId) {
      return serviceError(400, "badge_id is required");
    }
    const badge = this.store.getBadgeDefinition(badgeId);
    if (!badge) {
      return serviceError(404, "badge not found");
    }
    // Worded about the nominee rather than the caller: the same 409 now reaches somebody who is
    // reading it about a colleague, and "you already hold" would be a plainly wrong sentence.
    if (this.store.getBadgeAssignment(memberId, badge.family_key)) {
      return serviceError(409, "that member already holds a badge in this badge family");
    }
    const existing = this.store
      .listBadgeNominations({ memberId, status: "pending" })
      .find((nomination) => nomination.family_key === badge.family_key);
    if (existing) {
      return serviceError(
        409,
        "there is already a pending nomination for that member in this badge family",
      );
    }
    const evidence = input.evidence?.trim();
    if (!evidence) {
      return serviceError(400, "badge evidence is required");
    }
    if (evidence.length > ADMINBOT_BADGE_EVIDENCE_MAX) {
      return serviceError(
        400,
        `badge evidence cannot exceed ${ADMINBOT_BADGE_EVIDENCE_MAX} characters`,
      );
    }
    const nomination: AdminBotBadgeNomination = {
      id: `badge_nom_${randomUUID()}`,
      badge_id: badge.id,
      family_key: badge.family_key,
      member_id: memberId,
      // Left off a self-nomination, so a stored row keeps saying "the member put this forward
      // themselves" rather than becoming ambiguous with one an admin filed for them.
      ...(memberId === actorId ? {} : { nominated_by: actorId }),
      evidence,
      status: "pending",
      created_at: new Date().toISOString(),
    };
    this.store.saveBadgeNomination(nomination);
    this.recordAudit({
      type: "badge.nomination_submitted",
      actor: actorId,
      details: {
        member_id: memberId,
        badge_id: badge.id,
        family_key: badge.family_key,
        ...(memberId === actorId ? {} : { nominated_by: actorId }),
      },
    });
    const view = this.badgeNominationView(nomination);
    if (!view) {
      return serviceError(500, "badge nomination could not be read back");
    }
    return { ok: true, status: 200, payload: { nomination: view } };
  }

  /**
   * The board's member-contributed half.
   *
   * `approved` is what everybody sees, including a signed-out visitor -- the Opportunities tab is
   * public. A member additionally sees their own submissions whatever state they are in, so a
   * pending entry does not read as the tab having swallowed it. Nobody but an admin ever sees
   * somebody else's pending or rejected row.
   */
  listOpportunities(viewer?: {
    memberId?: string;
    isAdmin?: boolean;
  }): AdminBotServiceResponse<{ opportunities: AdminBotOpportunityView[] }> {
    const all = this.store.listOpportunities();
    const visible = all.filter((opportunity) => {
      if (opportunity.status === "approved" || viewer?.isAdmin) {
        return true;
      }
      return Boolean(viewer?.memberId && opportunity.submitted_by_member_id === viewer.memberId);
    });
    return {
      ok: true,
      status: 200,
      payload: { opportunities: visible.map((entry) => this.opportunityView(entry)) },
    };
  }

  private opportunityView(opportunity: AdminBotOpportunity): AdminBotOpportunityView {
    const name = opportunity.submitted_by_member_id
      ? this.store.getLabMember(opportunity.submitted_by_member_id)?.name
      : undefined;
    return { ...opportunity, ...(name ? { submitted_by_name: name } : {}) };
  }

  submitOpportunity(
    memberId: string,
    input: Partial<AdminBotOpportunityInput>,
  ): AdminBotServiceResponse<{ opportunity: AdminBotOpportunityView }> {
    const member = this.store.getLabMember(memberId);
    if (!member) {
      return serviceError(404, `unknown member ${memberId}`);
    }
    const validated = validateAdminBotOpportunity(input);
    if (!validated.ok) {
      return serviceError(400, validated.error);
    }
    const now = new Date().toISOString();
    const opportunity: AdminBotOpportunity = {
      id: `opp_${randomUUID()}`,
      ...validated.value,
      deadline_aoe: validated.value.deadline_aoe ?? "",
      status: "pending",
      submitted_by_member_id: memberId,
      created_at: now,
      updated_at: now,
    };
    this.store.saveOpportunity(opportunity);
    this.recordAudit({
      type: "opportunity.submitted",
      actor: memberId,
      details: { opportunity_id: opportunity.id, name: opportunity.name },
    });
    return { ok: true, status: 201, payload: { opportunity: this.opportunityView(opportunity) } };
  }

  /**
   * Edits an entry in place.
   *
   * A member may only touch their own, and only while it is still pending: once an admin has put it
   * on the board, changing the text underneath that decision would make the review meaningless. An
   * admin may edit any entry at any time, which is the path for fixing a typo in something already
   * published.
   */
  updateOpportunity(
    opportunityId: string,
    input: Partial<AdminBotOpportunityInput>,
    actor: { memberId: string; isAdmin?: boolean },
  ): AdminBotServiceResponse<{ opportunity: AdminBotOpportunityView }> {
    const existing = this.store.getOpportunity(opportunityId);
    if (!existing) {
      return serviceError(404, "opportunity not found");
    }
    const owns = existing.submitted_by_member_id === actor.memberId;
    if (!actor.isAdmin && !owns) {
      return serviceError(403, "not your opportunity");
    }
    if (!actor.isAdmin && existing.status !== "pending") {
      return serviceError(409, "a reviewed opportunity can only be changed by an admin");
    }
    const validated = validateAdminBotOpportunity(input);
    if (!validated.ok) {
      return serviceError(400, validated.error);
    }
    const updated: AdminBotOpportunity = {
      ...existing,
      ...validated.value,
      deadline_aoe: validated.value.deadline_aoe ?? "",
      updated_at: new Date().toISOString(),
    };
    this.store.saveOpportunity(updated);
    this.recordAudit({
      type: "opportunity.updated",
      actor: actor.memberId,
      details: { opportunity_id: updated.id },
    });
    return { ok: true, status: 200, payload: { opportunity: this.opportunityView(updated) } };
  }

  /**
   * File something a sweep found, as a candidate for an admin to publish or throw away.
   *
   * Always `pending`, never approved: a sweep has no judgement about whether a programme is one
   * this lab cares about, and the board is served to signed-out visitors. The review state that
   * already existed for member submissions is the same one used here, for the same reason.
   *
   * Two refusals, and the second is what makes the queue survivable:
   *
   *   - A source already on the board is not news. The sweep re-reads the same hubs every week
   *     and would otherwise file the same programme every week.
   *   - A source somebody already *rejected* stays rejected. Rejected rows are kept rather than
   *     deleted, so they double as the suppression list: "no" means no, and it means it without
   *     a second table to keep in step. That is the opposite of what the deadline *refresh*
   *     does, deliberately -- there, a dismissed date must be proposable again when the page
   *     changes, because the page is the subject. Here the source is the subject, and asking
   *     twice about a programme the lab has declined is how a review queue becomes noise.
   */
  submitDiscoveredOpportunity(params: {
    input: Partial<AdminBotOpportunityInput>;
    discovery: AdminBotOpportunityDiscovery;
    actor: string;
  }): AdminBotServiceResponse<{ opportunity: AdminBotOpportunityView; filed: boolean }> {
    const sourceUrl = params.discovery.source_url.trim();
    if (!sourceUrl.startsWith("https://")) {
      return serviceError(400, "a discovered opportunity must name the https page it came from");
    }
    const validated = validateAdminBotOpportunity(params.input);
    if (!validated.ok) {
      return serviceError(400, validated.error);
    }
    const already = this.store
      .listOpportunities()
      .find((entry) => entry.discovered?.source_url === sourceUrl || entry.link === sourceUrl);
    if (already) {
      return {
        ok: true,
        status: 200,
        payload: { opportunity: this.opportunityView(already), filed: false },
      };
    }
    const now = new Date().toISOString();
    const opportunity: AdminBotOpportunity = {
      id: `opp_${randomUUID()}`,
      ...validated.value,
      deadline_aoe: validated.value.deadline_aoe ?? "",
      status: "pending",
      discovered: {
        feed: params.discovery.feed,
        source_url: sourceUrl,
        evidence: params.discovery.evidence.trim().slice(0, ADMINBOT_OPPORTUNITY_TEXT_MAX),
        found_at: now,
      },
      created_at: now,
      updated_at: now,
    };
    this.store.saveOpportunity(opportunity);
    this.recordAudit({
      type: "opportunity.discovered",
      actor: params.actor,
      details: {
        opportunity_id: opportunity.id,
        feed: params.discovery.feed,
        source_url: sourceUrl,
      },
    });
    return {
      ok: true,
      status: 200,
      payload: { opportunity: this.opportunityView(opportunity), filed: true },
    };
  }

  /**
   * Record what the refresh sweep read off an entry's own page.
   *
   * Never writes `deadline_aoe`: see AdminBotOpportunityDeadlineProposal. The sweep is a reader
   * with no judgement about whether a page has been updated for this cycle yet, and this board is
   * planned against.
   *
   * A proposal that matches what is already stored is dropped rather than filed -- the sweep runs
   * on a schedule over pages that mostly do not change, and a review queue that fills up with
   * "still the same date" is one nobody reads.
   */
  proposeOpportunityDeadline(params: {
    opportunityId: string;
    deadlineAoe: string;
    sourceUrl: string;
    evidence: string;
    actor: string;
  }): AdminBotServiceResponse<{ opportunity: AdminBotOpportunityView; filed: boolean }> {
    const existing = this.store.getOpportunity(params.opportunityId);
    if (!existing) {
      return serviceError(404, "opportunity not found");
    }
    const deadline = params.deadlineAoe.trim();
    if (!isAdminBotOpportunityDeadline(deadline) || !deadline) {
      return serviceError(400, "a proposed deadline must be an AoE wall clock");
    }
    const sourceUrl = params.sourceUrl.trim();
    if (!sourceUrl.startsWith("https://")) {
      return serviceError(400, "a proposal must name the https page it was read from");
    }
    if (deadline === existing.deadline_aoe) {
      return {
        ok: true,
        status: 200,
        payload: { opportunity: this.opportunityView(existing), filed: false },
      };
    }
    const found = new Date().toISOString();
    const updated: AdminBotOpportunity = {
      ...existing,
      proposed_deadline: {
        deadline_aoe: deadline,
        source_url: sourceUrl,
        evidence: params.evidence.trim().slice(0, ADMINBOT_OPPORTUNITY_TEXT_MAX),
        found_at: found,
      },
      updated_at: found,
    };
    this.store.saveOpportunity(updated);
    this.recordAudit({
      type: "opportunity.deadline_proposed",
      actor: params.actor,
      details: {
        opportunity_id: updated.id,
        from: existing.deadline_aoe,
        to: deadline,
        source_url: sourceUrl,
      },
    });
    return {
      ok: true,
      status: 200,
      payload: { opportunity: this.opportunityView(updated), filed: true },
    };
  }

  /**
   * Accept the swept date onto the board, or throw the proposal away.
   *
   * Dismissing clears it rather than remembering the rejection: the page will be read again next
   * sweep, and a date somebody said no to last month may be the right one once the host updates
   * the page. What stops that becoming a loop is the equality check in
   * `proposeOpportunityDeadline` -- a dismissed date only comes back if the page still says it,
   * which is the case where asking again is the correct behaviour.
   */
  resolveOpportunityDeadlineProposal(
    opportunityId: string,
    accept: boolean,
    actor: string,
  ): AdminBotServiceResponse<{ opportunity: AdminBotOpportunityView }> {
    const existing = this.store.getOpportunity(opportunityId);
    if (!existing) {
      return serviceError(404, "opportunity not found");
    }
    const proposal = existing.proposed_deadline;
    if (!proposal) {
      return serviceError(404, "no deadline proposal to decide");
    }
    const now = new Date().toISOString();
    const { proposed_deadline: _cleared, ...rest } = existing;
    const updated: AdminBotOpportunity = {
      ...rest,
      ...(accept ? { deadline_aoe: proposal.deadline_aoe } : {}),
      updated_at: now,
    };
    this.store.saveOpportunity(updated);
    this.recordAudit({
      type: accept ? "opportunity.deadline_accepted" : "opportunity.deadline_dismissed",
      actor,
      details: {
        opportunity_id: updated.id,
        deadline: proposal.deadline_aoe,
        source_url: proposal.source_url,
      },
    });
    return { ok: true, status: 200, payload: { opportunity: this.opportunityView(updated) } };
  }

  decideOpportunity(
    opportunityId: string,
    decision: Extract<AdminBotOpportunityStatus, "approved" | "rejected">,
    actor: string,
  ): AdminBotServiceResponse<{ opportunity: AdminBotOpportunityView }> {
    const existing = this.store.getOpportunity(opportunityId);
    if (!existing) {
      return serviceError(404, "opportunity not found");
    }
    const decided: AdminBotOpportunity = {
      ...existing,
      status: decision,
      decided_at: new Date().toISOString(),
      decided_by: actor,
      updated_at: new Date().toISOString(),
    };
    this.store.saveOpportunity(decided);
    this.recordAudit({
      type: decision === "approved" ? "opportunity.approved" : "opportunity.rejected",
      actor,
      details: { opportunity_id: decided.id, member_id: decided.submitted_by_member_id },
    });
    return { ok: true, status: 200, payload: { opportunity: this.opportunityView(decided) } };
  }

  deleteOpportunity(
    opportunityId: string,
    actor: { memberId: string; isAdmin?: boolean },
  ): AdminBotServiceResponse<{ deleted: true }> {
    const existing = this.store.getOpportunity(opportunityId);
    if (!existing) {
      return serviceError(404, "opportunity not found");
    }
    const owns = existing.submitted_by_member_id === actor.memberId;
    if (!actor.isAdmin && !owns) {
      return serviceError(403, "not your opportunity");
    }
    // Same reasoning as the edit: withdrawing your own suggestion is yours to do until it is on the
    // board, after which taking it down is the lab's call.
    if (!actor.isAdmin && existing.status !== "pending") {
      return serviceError(409, "a reviewed opportunity can only be removed by an admin");
    }
    this.store.deleteOpportunity(opportunityId);
    this.recordAudit({
      type: "opportunity.deleted",
      actor: actor.memberId,
      details: { opportunity_id: opportunityId },
    });
    return { ok: true, status: 200, payload: { deleted: true } };
  }

  /**
   * A non-admin's proposal to add somebody to the roster. Nothing reaches the roster here: the
   * request waits for an admin, and approval is the admin's own Add member save (see
   * POST /lab/members/requests/:id/approve in api/server.ts).
   */
  submitMemberRequest(
    requesterId: string,
    body: Record<string, unknown>,
  ): AdminBotServiceResponse<{ request: AdminBotMemberRequest }> {
    if (!this.store.getLabMember(requesterId)) {
      return serviceError(404, `unknown member ${requesterId}`);
    }
    const read = readAdminBotMemberRequest(body);
    if (!read.ok) {
      return serviceError(400, read.error);
    }
    const email = read.profile.email.toLowerCase();
    // Both checks are courtesy, not integrity -- approval re-runs the roster's own validation. They
    // exist so the requester hears "already here" now rather than an admin finding a duplicate later.
    if (
      this.store.listLabMembers().some((member) => member.email?.trim().toLowerCase() === email)
    ) {
      return serviceError(409, `${read.profile.email} is already on the roster`);
    }
    if (
      this.store
        .listMemberRequests({ status: "pending" })
        .some((request) => request.profile.email.toLowerCase() === email)
    ) {
      return serviceError(
        409,
        `a request to add ${read.profile.email} is already waiting for review`,
      );
    }
    const now = new Date().toISOString();
    const request: AdminBotMemberRequest = {
      id: `mreq_${randomUUID()}`,
      status: "pending",
      requested_by: requesterId,
      profile: read.profile,
      ...(read.meetings ? { meetings: read.meetings } : {}),
      ...(read.note ? { note: read.note } : {}),
      created_at: now,
      updated_at: now,
    };
    this.store.saveMemberRequest(request);
    this.recordAudit({
      type: "lab_member_request.submitted",
      actor: requesterId,
      details: { request_id: request.id, name: request.profile.name, email: request.profile.email },
    });
    return { ok: true, status: 201, payload: { request } };
  }

  editMemberRequest(
    requestId: string,
    actor: string,
    body: Record<string, unknown>,
  ): AdminBotServiceResponse<{ request: AdminBotMemberRequest }> {
    if (!adminBotIsAdminOrAbove(this.store.getLabMember(actor)?.privilege_level)) {
      return serviceError(403, "only an admin can edit a member request");
    }
    const existing = this.store.getMemberRequest(requestId);
    if (!existing) {
      return serviceError(404, "member request not found");
    }
    if (existing.status !== "pending") {
      return serviceError(409, "only pending member requests can be edited");
    }
    if (body.expected_updated_at !== existing.updated_at) {
      return serviceError(409, "this request changed; reload it before editing");
    }
    const read = readAdminBotMemberRequest(body);
    if (!read.ok) {
      return serviceError(400, read.error);
    }
    const email = read.profile.email.toLowerCase();
    if (
      this.store.listLabMembers().some((member) => member.email?.trim().toLowerCase() === email) ||
      this.store
        .listMemberRequests({ status: "pending" })
        .some(
          (request) => request.id !== requestId && request.profile.email.toLowerCase() === email,
        )
    ) {
      return serviceError(409, "this email already belongs to a member or pending request");
    }
    const request: AdminBotMemberRequest = {
      ...existing,
      profile: read.profile,
      note: read.note,
      updated_at: new Date(Math.max(Date.now(), Date.parse(existing.updated_at) + 1)).toISOString(),
    };
    this.store.saveMemberRequest(request);
    this.recordAudit({
      type: "lab_member_request.edited",
      actor,
      details: {
        request_id: requestId,
        previous_member_type: existing.profile.member_type,
        member_type: request.profile.member_type,
      },
    });
    return { ok: true, status: 200, payload: { request } };
  }

  /** An admin reads every request; anyone else reads only their own. */
  listMemberRequests(viewer: {
    memberId: string;
    isAdmin: boolean;
    status?: AdminBotMemberRequestStatus;
  }): AdminBotServiceResponse<{ requests: AdminBotMemberRequest[] }> {
    const requests = this.store.listMemberRequests({
      ...(viewer.isAdmin ? {} : { requestedBy: viewer.memberId }),
      ...(viewer.status ? { status: viewer.status } : {}),
    });
    return { ok: true, status: 200, payload: { requests } };
  }

  /**
   * Marks a pending request approved before its member is written, so a second admin pressing
   * Approve on the same card gets a 409 instead of creating the person twice. The caller settles it
   * with `settleMemberRequestApproval` once the save has either landed or failed.
   */
  claimMemberRequest(
    requestId: string,
    adminId: string,
    expectedUpdatedAt?: string,
  ): AdminBotServiceResponse<{ request: AdminBotMemberRequest }> {
    const existing = this.store.getMemberRequest(requestId);
    if (!existing) {
      return serviceError(404, "member request not found");
    }
    if (existing.status !== "pending") {
      return serviceError(409, `this request was already ${existing.status}`);
    }
    if (expectedUpdatedAt !== undefined && expectedUpdatedAt !== existing.updated_at) {
      return serviceError(409, "this request changed; reload it before approving");
    }
    const now = new Date().toISOString();
    const claimed: AdminBotMemberRequest = {
      ...existing,
      status: "approved",
      decided_at: now,
      decided_by: adminId,
      updated_at: now,
    };
    this.store.saveMemberRequest(claimed);
    return { ok: true, status: 200, payload: { request: claimed } };
  }

  settleMemberRequestApproval(
    request: AdminBotMemberRequest,
    outcome: { memberId: string } | { failed: true },
  ): AdminBotMemberRequest {
    if ("failed" in outcome) {
      // Back in the queue exactly as it was, so the admin can fix whatever the roster refused and
      // try again, rather than the request vanishing into an "approved" that created nobody.
      const { decided_at: _at, decided_by: _by, ...rest } = request;
      const reopened: AdminBotMemberRequest = {
        ...rest,
        status: "pending",
        updated_at: new Date().toISOString(),
      };
      this.store.saveMemberRequest(reopened);
      return reopened;
    }
    const approved: AdminBotMemberRequest = { ...request, member_id: outcome.memberId };
    this.store.saveMemberRequest(approved);
    this.recordAudit({
      type: "lab_member_request.approved",
      actor: request.decided_by ?? "",
      details: {
        request_id: request.id,
        member_id: outcome.memberId,
        requested_by: request.requested_by,
      },
    });
    return approved;
  }

  rejectMemberRequest(
    requestId: string,
    adminId: string,
    note: string | undefined,
  ): AdminBotServiceResponse<{ request: AdminBotMemberRequest }> {
    const existing = this.store.getMemberRequest(requestId);
    if (!existing) {
      return serviceError(404, "member request not found");
    }
    if (existing.status !== "pending") {
      return serviceError(409, `this request was already ${existing.status}`);
    }
    const now = new Date().toISOString();
    const trimmed = note?.trim();
    const rejected: AdminBotMemberRequest = {
      ...existing,
      status: "rejected",
      decided_at: now,
      decided_by: adminId,
      updated_at: now,
      ...(trimmed ? { decision_note: trimmed } : {}),
    };
    this.store.saveMemberRequest(rejected);
    this.recordAudit({
      type: "lab_member_request.rejected",
      actor: adminId,
      details: { request_id: requestId, requested_by: existing.requested_by },
    });
    return { ok: true, status: 200, payload: { request: rejected } };
  }

  /** The requester taking back their own request while it is still waiting. */
  withdrawMemberRequest(
    requestId: string,
    memberId: string,
  ): AdminBotServiceResponse<{ withdrawn: true }> {
    const existing = this.store.getMemberRequest(requestId);
    if (!existing) {
      return serviceError(404, "member request not found");
    }
    if (existing.requested_by !== memberId) {
      return serviceError(403, "not your request");
    }
    if (existing.status !== "pending") {
      return serviceError(409, `this request was already ${existing.status}`);
    }
    this.store.deleteMemberRequest(requestId);
    this.recordAudit({
      type: "lab_member_request.withdrawn",
      actor: memberId,
      details: { request_id: requestId },
    });
    return { ok: true, status: 200, payload: { withdrawn: true } };
  }

  decideBadgeNomination(
    nominationId: string,
    decision: Extract<AdminBotBadgeNominationStatus, "approved" | "rejected">,
    actor: string,
  ): AdminBotServiceResponse<{
    nomination: AdminBotBadgeNominationView;
    assignment?: AdminBotAssignedBadge;
  }> {
    const nomination = this.store.getBadgeNomination(nominationId);
    if (!nomination || nomination.status !== "pending") {
      return serviceError(404, "badge nomination not found");
    }
    const badge = this.store.getBadgeDefinition(nomination.badge_id);
    if (!badge) {
      return serviceError(404, "badge not found");
    }
    const now = new Date().toISOString();
    const decided: AdminBotBadgeNomination = {
      ...nomination,
      status: decision,
      decided_at: now,
      decided_by: actor,
    };
    this.store.saveBadgeNomination(decided);
    let assignment: AdminBotAssignedBadge | undefined;
    if (decision === "approved") {
      this.store.saveBadgeAssignment({
        member_id: nomination.member_id,
        badge_id: badge.id,
        family_key: badge.family_key,
        awarded_at: now,
        awarded_by: actor,
        source: "nomination",
        nomination_id: nomination.id,
        ...(nomination.evidence ? { evidence: nomination.evidence } : {}),
      });
      assignment = this.assignedBadgesFor(nomination.member_id).find(
        (entry) => entry.badge_id === badge.id,
      );
    }
    this.recordAudit({
      type: decision === "approved" ? "badge.nomination_approved" : "badge.nomination_rejected",
      actor,
      details: {
        nomination_id: nomination.id,
        member_id: nomination.member_id,
        badge_id: badge.id,
        family_key: badge.family_key,
      },
    });
    const view = this.badgeNominationView(decided);
    if (!view) {
      return serviceError(500, "badge nomination could not be read back");
    }
    return {
      ok: true,
      status: 200,
      payload: { nomination: view, ...(assignment ? { assignment } : {}) },
    };
  }

  private rosterBadgeViews(memberIds?: string[]): {
    badgesById: Map<string, AdminBotBadgeDefinition>;
    assignmentsByMember: Map<string, AdminBotBadgeAssignment[]>;
  } {
    const badgesById = new Map(this.store.listBadgeDefinitions().map((badge) => [badge.id, badge]));
    const assignmentsByMember = new Map<string, AdminBotBadgeAssignment[]>();
    for (const assignment of this.store.listBadgeAssignments(memberIds)) {
      const assigned = assignmentsByMember.get(assignment.member_id) ?? [];
      assigned.push(assignment);
      assignmentsByMember.set(assignment.member_id, assigned);
    }
    return { badgesById, assignmentsByMember };
  }

  private memberView<T extends AdminBotLabMember | AdminBotLabMemberSummary>(
    member: T,
    assigned: AdminBotAssignedBadge[],
    deadlines?: unknown[],
  ): T & { assigned_badges?: AdminBotAssignedBadge[] } {
    const followers = Math.max(member?.twitter_followers ?? 0, member?.linkedin_followers ?? 0);
    const mediaBadge =
      Number.isSafeInteger(followers) && followers > 1000
        ? this.store.getBadgeDefinition("community_building__media_impact")
        : undefined;
    // Audience eligibility is derived from the member record; legacy awards remain untouched.
    const visibleAssignments: AdminBotAssignedBadge[] = [];
    if (mediaBadge && Number.isSafeInteger(followers) && followers > 1000) {
      visibleAssignments.push({
        ...mediaBadge,
        badge_id: mediaBadge.id,
        member_id: member.id,
        awarded_at: member?.updated_at ?? mediaBadge.updated_at,
        awarded_by: member.id,
        source: "self_report",
        follower_count: followers,
        description: "More than 1,000 followers on X or LinkedIn (self-reported; higher count).",
      });
    }
    assigned = [
      ...visibleAssignments,
      ...assigned.filter(
        (badge) => !visibleAssignments.some((derived) => derived.badge_id === badge.badge_id),
      ),
    ];
    if (member.milestones?.length) {
      member = {
        ...member,
        milestones: reconcileDeadlineMilestones(
          member.milestones,
          deadlines ?? this.deadlineReadModel(DEADLINE_VENUES),
        ),
      } as T;
    }
    return { ...member, ...(assigned.length ? { assigned_badges: assigned } : {}) };
  }

  private assignedBadgesFor(
    memberId: string,
    assignments = this.store.listBadgeAssignments(memberId),
    badgesById = new Map(this.store.listBadgeDefinitions().map((badge) => [badge.id, badge])),
  ): AdminBotAssignedBadge[] {
    return assignments
      .flatMap((assignment) => {
        const badge = badgesById.get(assignment.badge_id);
        if (!badge) {
          return [];
        }
        return [
          {
            ...assignment,
            category: badge.category,
            name: badge.name,
            description:
              badge.id === "community_building__media_impact"
                ? "Historical Media Impact award; this count records awards, not followers."
                : badge.description,
            ...(badge.criteria_url ? { criteria_url: badge.criteria_url } : {}),
            ...(badge.tier ? { tier: badge.tier } : {}),
            sort_order: badge.sort_order,
          },
        ];
      })
      .toSorted(
        (left, right) =>
          left.sort_order - right.sort_order ||
          left.category.localeCompare(right.category) ||
          left.name.localeCompare(right.name) ||
          (left.tier ?? "").localeCompare(right.tier ?? ""),
      );
  }

  listBadgeSuggestions(
    params: { suggestedBy?: string; status?: AdminBotBadgeSuggestionStatus } = {},
  ): AdminBotServiceResponse<{ suggestions: AdminBotBadgeSuggestionView[] }> {
    const suggestions = this.store
      .listBadgeSuggestions(params)
      .map((suggestion) => this.badgeSuggestionView(suggestion));
    return { ok: true, status: 200, payload: { suggestions } };
  }

  /**
   * Propose a badge the catalogue does not have.
   *
   * This does not create anything. It files the case for a badge and leaves the decision with an
   * admin, because a badge definition is lab vocabulary: every nomination is phrased in it and
   * every holder's profile renders it, so it is not a thing one member should be able to mint. The
   * member's contribution is noticing the gap, which is the part an admin cannot do from the
   * catalogue alone.
   *
   * Validated at submission rather than at approval. The same shape rules the definition itself
   * must satisfy are checked here, so a suggestion that reaches the queue is one that can actually
   * be approved as written -- the alternative is an admin clicking approve and meeting a 400 about
   * a field the suggester is no longer around to fix.
   */
  submitBadgeSuggestion(
    actorId: string,
    input: AdminBotBadgeSuggestionInput,
  ): AdminBotServiceResponse<{ suggestion: AdminBotBadgeSuggestionView }> {
    const actor = this.store.getLabMember(actorId);
    if (!actor) {
      return serviceError(404, "member not found");
    }
    const fields = this.validateBadgeSuggestionFields(input);
    if (!fields.ok) {
      return fields;
    }
    const { category, name, description, tier, criteriaUrl } = fields.payload;
    const rationale = input.rationale?.trim() ?? "";
    if (!rationale) {
      return serviceError(400, "badge rationale is required");
    }
    if (rationale.length > ADMINBOT_BADGE_RATIONALE_MAX) {
      return serviceError(
        400,
        `badge rationale cannot exceed ${ADMINBOT_BADGE_RATIONALE_MAX} characters`,
      );
    }
    // Checked against the catalogue and against the queue, because they are different failures and
    // a member can act on both: the first means the badge is already there to nominate for, the
    // second means somebody got there first and the decision is pending.
    const familyKey =
      this.findExistingBadgeFamilyKey(category, name) ?? normalizeBadgeFamilyKey(category, name);
    const tierKey = tier?.toLowerCase() ?? "";
    const existingBadge = this.store
      .listBadgeDefinitions()
      .find(
        (badge) =>
          badge.family_key === familyKey && (badge.tier?.trim().toLowerCase() ?? "") === tierKey,
      );
    if (existingBadge) {
      return serviceError(409, "that badge already exists");
    }
    const queued = this.store
      .listBadgeSuggestions({ status: "pending" })
      .find(
        (suggestion) =>
          (this.findExistingBadgeFamilyKey(suggestion.category, suggestion.name) ??
            normalizeBadgeFamilyKey(suggestion.category, suggestion.name)) === familyKey &&
          (suggestion.tier?.trim().toLowerCase() ?? "") === tierKey,
      );
    if (queued) {
      return serviceError(409, "that badge has already been suggested and is awaiting a decision");
    }
    const suggestion: AdminBotBadgeSuggestion = {
      id: `badge_sug_${randomUUID()}`,
      category,
      name,
      description,
      ...(criteriaUrl ? { criteria_url: criteriaUrl } : {}),
      ...(tier ? { tier } : {}),
      rationale,
      suggested_by: actorId,
      status: "pending",
      created_at: new Date().toISOString(),
    };
    this.store.saveBadgeSuggestion(suggestion);
    this.recordAudit({
      type: "badge.suggestion_submitted",
      actor: actorId,
      details: { suggestion_id: suggestion.id, category, name, ...(tier ? { tier } : {}) },
    });
    return { ok: true, status: 200, payload: { suggestion: this.badgeSuggestionView(suggestion) } };
  }

  /**
   * Accept a suggested badge into the catalogue, or turn it down.
   *
   * Approval goes through `saveBadgeDefinition` rather than writing a definition here, so the
   * badge that lands is subject to every rule an admin-created one is -- family key resolution,
   * the duplicate-tier 409, the link check. That matters because the catalogue can move between
   * submission and decision: a badge somebody else added in the meantime makes this suggestion a
   * duplicate, and the right answer is to refuse the approval rather than to write a second badge
   * in the same family. The suggestion stays pending when that happens, so it can still be
   * rejected deliberately.
   */
  decideBadgeSuggestion(
    suggestionId: string,
    decision: Extract<AdminBotBadgeSuggestionStatus, "approved" | "rejected">,
    actor: string,
  ): AdminBotServiceResponse<{
    suggestion: AdminBotBadgeSuggestionView;
    badge?: AdminBotBadgeDefinition;
  }> {
    const suggestion = this.store.getBadgeSuggestion(suggestionId);
    if (!suggestion || suggestion.status !== "pending") {
      return serviceError(404, "badge suggestion not found");
    }
    let badge: AdminBotBadgeDefinition | undefined;
    if (decision === "approved") {
      const created = this.saveBadgeDefinition(
        {
          category: suggestion.category,
          name: suggestion.name,
          description: suggestion.description,
          ...(suggestion.criteria_url ? { criteria_url: suggestion.criteria_url } : {}),
          ...(suggestion.tier ? { tier: suggestion.tier } : {}),
        },
        actor,
      );
      if (!created.ok) {
        return created;
      }
      badge = created.payload.badge;
    }
    const decided: AdminBotBadgeSuggestion = {
      ...suggestion,
      status: decision,
      decided_at: new Date().toISOString(),
      decided_by: actor,
      ...(badge ? { created_badge_id: badge.id } : {}),
    };
    this.store.saveBadgeSuggestion(decided);
    this.recordAudit({
      type: decision === "approved" ? "badge.suggestion_approved" : "badge.suggestion_rejected",
      actor,
      details: {
        suggestion_id: suggestion.id,
        ...(suggestion.suggested_by ? { suggested_by: suggestion.suggested_by } : {}),
        ...(badge ? { badge_id: badge.id, family_key: badge.family_key } : {}),
      },
    });
    return {
      ok: true,
      status: 200,
      payload: { suggestion: this.badgeSuggestionView(decided), ...(badge ? { badge } : {}) },
    };
  }

  /**
   * The badge-shaped half of a suggestion, checked the way a definition is.
   *
   * Split out rather than inlined because `saveBadgeDefinition` runs these same rules at approval
   * time, and two hand-kept copies of "what makes a badge well-formed" is how a queue fills up
   * with items that cannot be approved. This is the submission-time copy; it reads the same
   * constants and returns the trimmed values the caller stores.
   */
  private validateBadgeSuggestionFields(
    input: AdminBotBadgeSuggestionInput,
  ): AdminBotServiceResponse<{
    category: string;
    name: string;
    description: string;
    tier?: string;
    criteriaUrl?: string;
  }> {
    const category = input.category?.trim() ?? "";
    const name = input.name?.trim() ?? "";
    const description = input.description?.trim() ?? "";
    const tier = input.tier?.trim() || undefined;
    const criteriaUrl = input.criteria_url?.trim() || undefined;
    if (!category) {
      return serviceError(400, "badge category is required");
    }
    if (category.length > ADMINBOT_BADGE_CATEGORY_MAX) {
      return serviceError(
        400,
        `badge category cannot exceed ${ADMINBOT_BADGE_CATEGORY_MAX} characters`,
      );
    }
    if (!name) {
      return serviceError(400, "badge name is required");
    }
    const nameError = validateLabel(name, "badge name");
    if (nameError) {
      return serviceError(400, nameError);
    }
    if (tier) {
      const tierError = validateLabel(tier, "badge tier");
      if (tierError) {
        return serviceError(400, tierError);
      }
    }
    if (!description) {
      return serviceError(400, "badge description is required");
    }
    if (description.includes("\n") || description.includes("\r")) {
      return serviceError(400, "badge description must be a single line");
    }
    if (description.length > ADMINBOT_BADGE_DESCRIPTION_MAX) {
      return serviceError(
        400,
        `badge description cannot exceed ${ADMINBOT_BADGE_DESCRIPTION_MAX} characters`,
      );
    }
    const criteriaError = validateExternalLink(criteriaUrl, "badge criteria");
    if (criteriaError) {
      return serviceError(400, criteriaError);
    }
    return {
      ok: true,
      status: 200,
      payload: {
        category,
        name,
        description,
        ...(tier ? { tier } : {}),
        ...(criteriaUrl ? { criteriaUrl } : {}),
      },
    };
  }

  private badgeSuggestionView(suggestion: AdminBotBadgeSuggestion): AdminBotBadgeSuggestionView {
    const suggesterName = suggestion.suggested_by
      ? this.store.getLabMember(suggestion.suggested_by)?.name
      : undefined;
    // `created_badge_id` is carried as stored rather than re-checked against the catalogue: there
    // is no path that deletes a badge definition, so an id that resolved once resolves forever.
    // Add the check here if one is ever added there.
    return {
      ...suggestion,
      ...(suggesterName ? { suggested_by_name: suggesterName } : {}),
    };
  }

  private badgeNominationView(
    nomination: AdminBotBadgeNomination,
  ): AdminBotBadgeNominationView | undefined {
    const badge = this.store.getBadgeDefinition(nomination.badge_id);
    if (!badge) {
      return undefined;
    }
    return {
      ...nomination,
      badge_category: badge.category,
      badge_name: badge.name,
      badge_description: badge.description,
      ...(badge.tier ? { badge_tier: badge.tier } : {}),
      ...(badge.criteria_url ? { badge_criteria_url: badge.criteria_url } : {}),
      ...(this.store.getLabMember(nomination.member_id)?.name
        ? { member_name: this.store.getLabMember(nomination.member_id)?.name }
        : {}),
      ...(nomination.nominated_by && this.store.getLabMember(nomination.nominated_by)?.name
        ? { nominator_name: this.store.getLabMember(nomination.nominated_by)?.name }
        : {}),
    };
  }

  /**
   * One author's account of their own week on one paper.
   *
   * A member writes their own entry and nobody else's -- not even an admin, who gets no exception
   * here for the same reason they get none on a reimbursement they did not make: the value of the
   * log is that each line is first-hand. What an admin can do is read it and chase a missing one.
   *
   * The week is the caller's only when they say so: an entry defaults to the week containing
   * `now`, so the ordinary case (writing on Sunday about the week just ending) needs no date at
   * all, and back-filling last week is possible but deliberate.
   */
  savePaperWeeklyUpdate(params: {
    paperId: string;
    memberId: string;
    body: string;
    weekStart?: string;
    nowIso?: string;
  }): AdminBotServiceResponse<{ update: AdminBotPaperWeeklyUpdate }> {
    const paper = this.store.getPaper(params.paperId);
    if (!paper) {
      return serviceError(404, "paper not found");
    }
    const member = this.store.getLabMember(params.memberId);
    if (!member) {
      return serviceError(404, "member not found");
    }
    if (!adminBotIsAdminOrAbove(member.privilege_level) && !this.memberOwnsPaper(member, paper)) {
      return serviceError(403, "Members can only update projects they authored");
    }
    const body = params.body.trim().slice(0, adminBotWeeklyUpdateBodyMax);
    if (!body) {
      return serviceError(400, "a weekly update needs something in it");
    }
    const now = params.nowIso ?? new Date().toISOString();
    const weekStart = params.weekStart ?? adminBotWeekStart(now);
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(weekStart)) {
      return serviceError(400, "week_start must be a YYYY-MM-DD date");
    }
    const existing = this.store
      .listPaperWeeklyUpdates({ paperId: params.paperId, weekStart })
      .find((update) => update.member_id === params.memberId);
    const update: AdminBotPaperWeeklyUpdate = {
      paper_id: params.paperId,
      member_id: params.memberId,
      week_start: weekStart,
      body,
      created_at: existing?.created_at ?? now,
      updated_at: now,
    };
    this.store.savePaperWeeklyUpdate(update);
    this.recordAudit({
      type: "paper_weekly_update.saved",
      actor: params.memberId,
      // The prose stays out of the audit line: it is somebody's account of their own week, and
      // the audit log is read by more people than the paper card is.
      details: { paper_id: params.paperId, week_start: weekStart },
    });
    return { ok: true, status: 200, payload: { update } };
  }

  listPaperWeeklyUpdates(
    paperId: string,
  ): AdminBotServiceResponse<{ updates: AdminBotPaperWeeklyUpdate[] }> {
    return {
      ok: true,
      status: 200,
      payload: { updates: this.store.listPaperWeeklyUpdates({ paperId }) },
    };
  }

  /**
   * Who has not written their entry for the week containing `nowIso`.
   *
   * The preview behind the Sunday sweep, and the same walk it sends from. Dormant and closed
   * papers are left out: nobody owes a weekly line on a paper that is resting or rejected, and a
   * sweep that asked would teach people to ignore it.
   */
  collectWeeklyUpdateGaps(nowIso?: string): AdminBotServiceResponse<{
    week_start: string;
    gaps: AdminBotWeeklyUpdateGap[];
  }> {
    return this.withRosterSnapshot(() => this.sweepCollectWeeklyUpdateGaps(nowIso));
  }

  private sweepCollectWeeklyUpdateGaps(nowIso?: string): AdminBotServiceResponse<{
    week_start: string;
    gaps: AdminBotWeeklyUpdateGap[];
  }> {
    const now = nowIso ? new Date(nowIso) : new Date();
    const weekStart = adminBotWeekStart(now);
    // The head professor is not asked for a weekly line, on any paper. She supervises nearly
    // everything the lab writes, so the author lists put her on nearly every paper -- and a weekly
    // update is an account of your own week's work on one paper, which is not what a supervisor's
    // week is made of. sendMemberNudge already refuses to message her, so before this she was
    // never actually asked; she was simply listed as owing a line on all of it, which showed up
    // twice over -- as the whole lab's output in the admin's Sunday preview, and as a permanently
    // unanswered row against her name on every paper card her coauthors read on a Monday.
    // Dropped from the walk itself rather than filtered at the send, so the preview and the sweep
    // keep agreeing with each other, which is the property collectWeeklyUpdateGaps exists to have.
    const headProfessorId = this.resolveSettings().head_professor_member_id?.trim();
    const papers = this.store
      .listPapers()
      .filter((paper) => !isPaperDormant(paper, now) && !isPaperClosed(paper))
      .map((paper) => ({
        id: paper.id,
        title: paper.title,
        // Everyone on the author list the roster can name, first author included. A weekly line is
        // asked of the people doing the work, which is not the same set as the one slot ownership
        // picks out -- that one names a single person to chase for an artifact.
        member_ids: [
          ...this.resolvePaperSlotOwner(paper, "first_author"),
          ...this.resolvePaperSlotOwner(paper, "coauthors"),
        ].filter((memberId) => !headProfessorId || memberId !== headProfessorId),
      }));
    const gaps = findWeeklyUpdateGaps({
      papers,
      updates: this.store.listPaperWeeklyUpdates({ weekStart }),
      weekStart,
    });
    return { ok: true, status: 200, payload: { week_start: weekStart, gaps } };
  }

  /**
   * The Sunday pass: one Slack message per person, listing every paper they owe a line on.
   *
   * Cadence is a property of the product, not of whatever schedule invokes it -- the audit ledger
   * records who was asked about which week, so a crontab that fires hourly, a manual press and two
   * hosts running the same job cannot turn this into a nag. That is also why the week is in the
   * ledger key: the same person is asked again next week, and only next week.
   */
  async sendWeeklyUpdateNudges(
    actor: string,
    nowIso?: string,
  ): Promise<
    AdminBotServiceResponse<AdminBotMemberNudgeResult & { week_start: string; asked: string[] }>
  > {
    const collected = this.collectWeeklyUpdateGaps(nowIso);
    if (!collected.ok) {
      return collected;
    }
    const { week_start: weekStart, gaps } = collected.payload;
    const now = nowIso ? new Date(nowIso) : new Date();
    const alreadyAsked = this.weeklyUpdateAskedFor(weekStart);
    const byMember = new Map<string, string[]>();
    for (const gap of gaps) {
      if (alreadyAsked.has(gap.member_id)) {
        continue;
      }
      byMember.set(gap.member_id, [...(byMember.get(gap.member_id) ?? []), gap.paper_title]);
    }
    const created: AdminBotMemberNudgeResult["created"] = [];
    const skipped: AdminBotMemberNudgeResult["skipped"] = [];
    const asked: string[] = [];
    const policy = this.engagementPolicy();
    const ledger = this.nudgeLedgerIndex();
    const enforce = this.engagementEnforced();
    for (const [memberId, titles] of byMember) {
      const member = this.store.getLabMember(memberId);
      // Only with the policy switched on: off, the weekly ask goes to everyone it always did.
      const gate = !enforce
        ? ({ allowed: true } as const)
        : member
          ? this.longTermReminderGate(member, "weekly_notes", { policy, ledger, now })
          : ({ allowed: false, reason: "unclassified" } as const);
      if (!gate.allowed) {
        if (gate.reason !== "off") {
          skipped.push({ member_id: memberId, reason: longTermReminderSkipReason(gate) });
        }
        continue;
      }
      const result = await this.sendMemberNudge(
        {
          channel: "slack",
          recipient_member_ids: [memberId],
          message: buildWeeklyUpdateMessage({ titles, weekStart }),
          kind: "nudge",
          title: WEEKLY_UPDATE_NUDGE_TITLE,
          tab: "myWork",
          // Not important: a skipped week is a gap in a log, and next Monday asks again.
        },
        actor,
      );
      if (!result.ok) {
        skipped.push({ member_id: memberId, reason: result.error.message });
        continue;
      }
      created.push(...result.payload.created);
      skipped.push(...result.payload.skipped);
      if (result.payload.created.length > 0) {
        asked.push(memberId);
      }
    }
    if (asked.length > 0) {
      this.stampNudgeLedger(asked.map(longTermReminderStamp), now.toISOString());
      this.recordAudit({
        type: "paper_weekly_updates.nudged",
        actor,
        details: { week_start: weekStart, member_ids: asked },
      });
    }
    return { ok: true, status: 200, payload: { created, skipped, week_start: weekStart, asked } };
  }

  /** Members already asked about this week, from the audit ledger. */
  private weeklyUpdateAskedFor(weekStart: string): Set<string> {
    const asked = new Set<string>();
    for (const event of this.store.listAuditEvents()) {
      if (event.type !== "paper_weekly_updates.nudged") {
        continue;
      }
      const details = event.details as { week_start?: unknown; member_ids?: unknown } | undefined;
      if (details?.week_start !== weekStart || !Array.isArray(details.member_ids)) {
        continue;
      }
      for (const id of details.member_ids) {
        if (typeof id === "string") {
          asked.add(id);
        }
      }
    }
    return asked;
  }

  /**
   * Who the lab is chasing about the ICLR pre-registration, and what each of them is owed.
   *
   * The addressable set is "batch 1, 2 or 3", where an explicit batch comes from the spreadsheet's
   * Test Onboard column and every full member counts as batch 3. A member with neither -- no batch
   * and not a full member -- is deliberately untouched: those are the people the lab has not
   * started onboarding, and a nudge about a submission plan would be the first thing AdminBot ever
   * said to them.
   *
   * Two outcomes, because two different things are wanted from these people:
   *   - no paper aimed at ICLR: they are asked to pre-register, with the reason spelled out.
   *   - some paper aimed at ICLR: they are asked to bring the *rest* of their papers up to date,
   *     which is the thing that is actually outstanding for them.
   *
   * Dormant and closed papers are left out of both counts. A rejected paper is not a plan.
   */
  collectPreRegistrationNudges(
    params: { venue?: string; nowIso?: string } = {},
  ): AdminBotServiceResponse<{
    venue: string;
    hours_until_meeting: number;
    due: boolean;
    missing: Array<{ member_id: string; name: string; paper_count: number }>;
    stale: Array<{ member_id: string; name: string; registered: number; unregistered: number }>;
    /** Who the sweep deliberately skipped, so the exclusion is visible rather than assumed. */
    excluded: string[];
    /**
     * False when no head professor is configured, in which case nobody is exempt.
     *
     * Surfaced rather than left implicit: the exemption is keyed on a settings field, and a
     * settings field that is unset makes an exclusion silently do nothing. A preview that says
     * "excluded: none, head professor not configured" is the difference between choosing not to
     * exempt the PI and not noticing that you failed to.
     */
    head_professor_configured: boolean;
  }> {
    const venue = params.venue?.trim() || "ICLR";
    const now = params.nowIso ? new Date(params.nowIso) : new Date();
    const schedule = this.groupMeetingSchedule();
    // The head professor runs the meeting this reminder is aimed at. They are on nearly every
    // paper in the lab as the supervisor rather than as the person who would register it, so
    // chasing them about "your 84 active papers" is both wrong and the fastest way to make the
    // whole reminder look untrustworthy.
    const headProfessor = this.resolveSettings().head_professor_member_id?.trim() ?? "";
    const excluded: string[] = [];
    const papers = this.store
      .listPapers()
      .filter((paper) => !isPaperDormant(paper, now) && !isPaperClosed(paper));
    const missing: Array<{ member_id: string; name: string; paper_count: number }> = [];
    const stale: Array<{
      member_id: string;
      name: string;
      registered: number;
      unregistered: number;
    }> = [];
    const roster = this.store.listLabMembers();
    const owned = paperIdsByOwner(roster, papers, rosterNameCounts(roster));
    for (const member of roster) {
      if (member.status === "alumni" || member.status === "external") {
        continue;
      }
      // Columns R and S of the lab spreadsheet, and nothing else -- see the helper for why
      // `privilege_level` is not this question and why alumni are out even when they carry a
      // batch. Shared with the onboarding ladder rather than copied: "has the lab already emailed
      // this person" is one question, and two copies of it drifting is how one sweep starts
      // chasing somebody the other has decided is out of scope.
      if (!adminBotHasBeenOnboardEmailed(member)) {
        continue;
      }
      if (headProfessor && member.id === headProfessor) {
        excluded.push(member.id);
        continue;
      }
      const ownIds = new Set(owned.get(member.id));
      const own = papers.filter((paper) => ownIds.has(paper.id));
      if (own.length === 0) {
        continue;
      }
      const registered = own.filter((paper) => paperTargetsVenue(paper, venue));
      if (registered.length === 0) {
        missing.push({ member_id: member.id, name: member.name, paper_count: own.length });
        continue;
      }
      if (registered.length < own.length) {
        stale.push({
          member_id: member.id,
          name: member.name,
          registered: registered.length,
          unregistered: own.length - registered.length,
        });
      }
    }
    return {
      ok: true,
      status: 200,
      payload: {
        venue,
        hours_until_meeting: Math.round(hoursUntilGroupMeeting(now, schedule) * 10) / 10,
        due: isGroupMeetingNudgeDue(now, schedule),
        missing,
        stale,
        excluded,
        head_professor_configured: Boolean(headProfessor),
      },
    };
  }

  /**
   * The meeting every group-meeting sweep is aimed at, from settings or the lab's default.
   *
   * Public because the API layer needs it too: resolving the Monday invite means asking the
   * calendar which events land on the scheduled weekday, and a route that guessed "Monday" for
   * itself would drift the moment an admin moved the meeting in settings.
   */
  groupMeetingSchedule(): GroupMeetingSchedule {
    const settings = this.resolveSettings();
    return {
      weekday:
        typeof settings.group_meeting_weekday === "number"
          ? settings.group_meeting_weekday
          : adminBotDefaultGroupMeeting.weekday,
      time: settings.group_meeting_time?.trim() || adminBotDefaultGroupMeeting.time,
      timezone: settings.group_meeting_timezone?.trim() || adminBotDefaultGroupMeeting.timezone,
    };
  }

  /**
   * Send the pre-meeting pre-registration reminders.
   *
   * Refuses outside the twenty-hour window unless `force` says otherwise: the window is the whole
   * point of the message ("before Monday's meeting"), and one sent on a Wednesday is a different,
   * worse message. `force` exists so an admin can send deliberately after checking the preview.
   *
   * One reminder per member per meeting, from the audit ledger -- an hourly cron, a retry and a
   * manual press all collapse into one.
   */
  async sendPreRegistrationNudges(
    actor: string,
    params: { venue?: string; nowIso?: string; force?: boolean } = {},
  ): Promise<
    AdminBotServiceResponse<
      AdminBotMemberNudgeResult & { skipped_reason?: string; asked: string[] }
    >
  > {
    const collected = this.collectPreRegistrationNudges(params);
    if (!collected.ok) {
      return collected;
    }
    const { venue, due, missing, stale } = collected.payload;
    if (!due && params.force !== true) {
      return {
        ok: true,
        status: 200,
        payload: {
          created: [],
          skipped: [],
          asked: [],
          skipped_reason: `not within ${adminBotGroupMeetingNudgeWindowHours} hours of the group meeting`,
        },
      };
    }
    const now = params.nowIso ? new Date(params.nowIso) : new Date();
    const meetingKey = this.groupMeetingKey(now);
    const alreadyAsked = this.preRegistrationAskedFor(meetingKey);
    const created: AdminBotMemberNudgeResult["created"] = [];
    const skipped: AdminBotMemberNudgeResult["skipped"] = [];
    const asked: string[] = [];
    const send = async (memberId: string, message: string) => {
      if (alreadyAsked.has(memberId)) {
        return;
      }
      const result = await this.sendMemberNudge(
        {
          channel: "slack",
          recipient_member_ids: [memberId],
          message,
          kind: "paper_slot",
          title: "Register your paper's target venue",
          tab: "myWork",
          // Important: the sweep runs before the group meeting, and a paper nobody registered is a
          // paper the meeting cannot plan around -- which is only discovered in the meeting.
          important: true,
        },
        actor,
      );
      if (!result.ok) {
        skipped.push({ member_id: memberId, reason: result.error.message });
        return;
      }
      created.push(...result.payload.created);
      skipped.push(...result.payload.skipped);
      if (result.payload.created.length > 0) {
        asked.push(memberId);
      }
    };
    for (const row of missing) {
      await send(
        row.member_id,
        buildPreRegistrationMessage({ venue, paperCount: row.paper_count }),
      );
    }
    for (const row of stale) {
      await send(
        row.member_id,
        buildRegistrationUpdateMessage({ venue, unregistered: row.unregistered }),
      );
    }
    if (asked.length > 0) {
      this.recordAudit({
        type: "prereg.nudged",
        actor,
        details: { meeting: meetingKey, venue, member_ids: asked },
      });
    }
    return { ok: true, status: 200, payload: { created, skipped, asked } };
  }

  /** The meeting a moment belongs to, as a stable key for the ledger. */
  private groupMeetingKey(now: Date): string {
    const hours = hoursUntilGroupMeeting(now, this.groupMeetingSchedule());
    const meeting = new Date(now.getTime() + hours * 60 * 60 * 1000);
    return meeting.toISOString().slice(0, 10);
  }

  private preRegistrationAskedFor(meetingKey: string): Set<string> {
    const asked = new Set<string>();
    for (const event of this.store.listAuditEvents()) {
      if (event.type !== "prereg.nudged") {
        continue;
      }
      const details = event.details as { meeting?: unknown; member_ids?: unknown } | undefined;
      if (details?.meeting !== meetingKey || !Array.isArray(details.member_ids)) {
        continue;
      }
      for (const id of details.member_ids) {
        if (typeof id === "string") {
          asked.add(id);
        }
      }
    }
    return asked;
  }

  /**
   * Every pair of roster rows that looks like one person.
   *
   * Read-only and computed on demand -- see findDuplicateMembers for why it is not an index. This
   * is the list behind the Lab Members duplicates panel; nothing merges without an admin naming
   * both ids.
   */
  listDuplicateMembers(): AdminBotServiceResponse<{
    pairs: MemberDuplicatePair<AdminBotLabMember>[];
  }> {
    return {
      ok: true,
      status: 200,
      payload: { pairs: findDuplicateMembers(this.store.listLabMembers()) },
    };
  }

  /**
   * Fold one roster row into another and retire it.
   *
   * The lab's two ingestion paths -- the Quick-Start survey and the Slack member export -- write
   * different halves of the same person under different ids, so "Terry Jingchen Zhang" holds the
   * career detail and "Terry Zhang" holds the Slack id and the address. Neither page shows the
   * whole person, and every count that walks the roster counts them twice.
   *
   * Three things happen, in this order, and the order matters:
   *
   *   1. the survivor gains everything only the duplicate knew (planMemberMerge; a disagreement
   *      is kept as the survivor's answer and reported, never silently resolved)
   *   2. every row that named the duplicate is repointed at the survivor, including the login
   *      credential -- if the survivor has none of their own
   *   3. the duplicate's sessions are revoked and the row is deleted
   *
   * Reversible only from the audit line, which is why that line carries the whole retired record
   * rather than its id: undoing a merge means re-creating it, and a merge is easy to regret when
   * two people really do share a name.
   */
  mergeLabMembers(params: {
    survivorId: string;
    duplicateId: string;
    actorId: string;
  }): AdminBotServiceResponse<{
    member: AdminBotLabMember;
    conflicts: MemberMergeConflict[];
    moved: Record<string, number>;
  }> {
    if (params.survivorId === params.duplicateId) {
      return serviceError(400, "a member cannot be merged into themselves");
    }
    if (this.store.retiredMemberTarget(params.survivorId)) {
      return serviceError(
        409,
        "the merge survivor uses a retired member id; reconcile that duplicate first",
      );
    }
    const survivor = this.store.getLabMember(params.survivorId);
    if (!survivor) {
      return serviceError(404, "member not found");
    }
    const duplicate = this.store.getLabMember(params.duplicateId);
    if (!duplicate) {
      return serviceError(404, "duplicate member not found");
    }
    const now = new Date().toISOString();
    const { patch, conflicts } = planMemberMerge(
      survivor as unknown as Record<string, unknown>,
      duplicate as unknown as Record<string, unknown>,
    );
    const patched: AdminBotLabMember = {
      ...survivor,
      ...(patch as Partial<AdminBotLabMember>),
      id: survivor.id,
      updated_at: now,
    };
    // Remembered so the daily imports recognize the retired record's id, addresses and Slack
    // account as this person instead of re-creating the duplicate the next morning.
    const merged: AdminBotLabMember = { ...patched, ...absorbedIdentity(patched, duplicate) };
    // The duplicate's record is retired, and its privilege does not survive into the merged one,
    // so folding the last maintainer into anybody else would leave the lab with none.
    if (
      leavesNoMaintainer(this.store.listLabMembers(), {
        removedIds: [duplicate.id],
        replacement: merged,
      })
    ) {
      return serviceError(409, LAST_MAINTAINER_REFUSAL);
    }
    reconcileBirthdayEvent(this.calendarProposalDeps, duplicate, true);
    this.store.saveLabMember(merged);
    reconcileBirthdayEvent(this.calendarProposalDeps, merged);
    const moved = this.store.reassignMemberReferences(params.duplicateId, params.survivorId);
    this.store.revokeSessionsForMember(params.duplicateId, now);
    this.store.retireLabMember(params.duplicateId, params.survivorId, now);
    this.recordAudit({
      type: "lab_member.merged",
      actor: params.actorId,
      details: {
        survivor_id: params.survivorId,
        duplicate_id: params.duplicateId,
        moved,
        conflicts,
        // The whole retired record: a merge has no undo, and an id alone would not be enough to
        // put back what was folded in.
        retired_record: duplicate,
      },
    });
    return { ok: true, status: 200, payload: { member: merged, conflicts, moved } };
  }

  /**
   * Give one member a new id, carrying everything that named the old one.
   *
   * The id is the key papers, sessions, credentials and settings hold, which is why the editor
   * keeps it read-only -- and also why a bad one (a generated `mem_<uuid>`, a typo from an import)
   * is worth fixing once rather than living with. Sessions move with it rather than being revoked
   * as a merge's are: a merge judges that two records are one person and can be wrong, a rename
   * is the same person under a new key, so signing them out would cost a login and buy nothing.
   */
  renameLabMember(params: {
    memberId: string;
    newId: string;
    actorId: string;
  }): AdminBotServiceResponse<{ member: AdminBotLabMember; changed: Record<string, number> }> {
    if (this.store.retiredMemberTarget(params.memberId)) {
      return serviceError(
        409,
        "this member id was retired by a merge; reconcile the duplicate instead of renaming it",
      );
    }
    const newId = params.newId.trim();
    if (!MEMBER_ID_PATTERN.test(newId)) {
      return serviceError(
        400,
        "a member id is lowercase letters and digits, joined by single hyphens or underscores (at most 64 characters)",
      );
    }
    if (newId === params.memberId) {
      return serviceError(400, "that is already this member's id");
    }
    if (MEMBER_RENAME_RESERVED_IDS.has(newId)) {
      return serviceError(
        400,
        `"${newId}" is also a word the records use (an access level, status or type), so it cannot be a member id`,
      );
    }
    const member = this.store.getLabMember(params.memberId);
    if (!member) {
      return serviceError(404, "member not found");
    }
    if (MEMBER_RENAME_RESERVED_IDS.has(params.memberId)) {
      // The sweep matches the old id as a whole value everywhere, so it would rewrite that word
      // in every record that uses it -- every member's access level, for an id of "member".
      return serviceError(
        409,
        `"${params.memberId}" is also a word the records use (an access level, status or type), so renaming it would rewrite those too; it has to be changed by hand`,
      );
    }
    if (this.store.retiredMemberTarget(newId)) {
      return serviceError(409, `member id "${newId}" was retired by a merge and cannot be reused`);
    }
    if (this.store.getLabMember(newId)) {
      return serviceError(409, `member id "${newId}" is already taken`);
    }
    let changed: Record<string, number>;
    try {
      changed = this.store.renameMemberId(params.memberId, newId);
    } catch (error) {
      if (error instanceof MemberRenameBlockedError) {
        return serviceError(409, error.message);
      }
      // A constraint failure means some table already holds a row keyed on the new id -- a leftover
      // from a deleted or merged member. The store rolled back, so nothing moved.
      return serviceError(
        409,
        `could not move every record to "${newId}": ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const renamed = this.store.getLabMember(newId);
    if (!renamed) {
      // The sweep re-keys the roster row like any other; reaching here means it did not.
      return serviceError(500, "the member record did not move to the new id");
    }
    this.recordAudit({
      type: "lab_member.id_changed",
      actor: params.actorId,
      details: { from_id: params.memberId, to_id: newId, name: member.name, changed },
    });
    return { ok: true, status: 200, payload: { member: renamed, changed } };
  }

  /**
   * An admin's change of the address a member signs in with: the member's own `/auth/email`,
   * without their password. It exists for the member who signed up with the wrong address or can
   * no longer reach the old inbox, which is exactly when they cannot do it themselves.
   *
   * The credential row (what login looks up) and the roster email move together in one store
   * transaction, as they do for the member's own change. A member who has not claimed an account
   * yet has no credential, so only the roster email moves -- it is the address they will claim
   * with. Sessions stay signed in, as for a rename: the same person at a new address. Any
   * outstanding password-reset link is burned, because it went to the address being replaced.
   *
   * Two refusals the member's own change does not need, because this one skips the password:
   * `self` -- an admin's own sign-in email changes in My Profile, behind their password.
   * `head professor` -- moving the PI's sign-in moves where their password reset goes, so only the
   * PI does it, in My Profile.
   */
  changeMemberLoginEmail(params: {
    memberId: string;
    newEmail: string;
    actorId: string;
  }): AdminBotServiceResponse<{
    member: AdminBotLabMember;
    email: string;
    previous_email: string | null;
    had_sign_in: boolean;
  }> {
    const email = params.newEmail.trim().toLowerCase();
    if (!email) {
      return serviceError(400, "a new email is required");
    }
    const formatError = validateEmailFormat(email, "email");
    if (formatError) {
      return serviceError(400, formatError);
    }
    if (params.memberId === params.actorId) {
      return serviceError(403, "change your own sign-in email in My Profile, with your password");
    }
    if (params.memberId === this.headProfessorMemberId()) {
      return serviceError(403, "only the head professor can change their own sign-in email");
    }
    const member = this.store.getLabMember(params.memberId);
    if (!member) {
      return serviceError(404, "member not found");
    }
    const credential = this.store.getCredentialByMemberId(params.memberId);
    const previous = (credential?.email ?? member.email ?? "").trim().toLowerCase() || null;
    if (email === previous) {
      return serviceError(400, "that is already this member's sign-in email");
    }
    // Specific rather than the self-service path's generic "unavailable": that one hides which
    // addresses have accounts from whoever is typing, and an admin can read the roster anyway.
    const holder = this.store.getCredentialByEmail(email);
    if (holder && holder.member_id !== params.memberId) {
      return serviceError(
        409,
        `${email} is already the sign-in email of member ${holder.member_id}`,
      );
    }
    if (this.store.getPendingRegistrationByEmail(email)) {
      return serviceError(409, `${email} belongs to a pending sign-up; approve or reject it first`);
    }
    // Another record carrying the address on any of its email fields is the same person twice, or
    // a typo that would route their mail to someone else. Either way it is a merge or a correction
    // of that record first, as creating a member refuses it (member-create.ts).
    const other = this.store
      .listLabMembers()
      .find(
        (candidate) =>
          candidate.id !== params.memberId &&
          [candidate.email, candidate.correspondence_email, candidate.calendar_email].some(
            (address) => address?.trim().toLowerCase() === email,
          ),
      );
    if (other) {
      return serviceError(409, `${email} is already on the roster for member ${other.id}`);
    }
    const now = new Date().toISOString();
    if (credential) {
      // The password hash is the guard the member's own change uses against a concurrent password
      // change; here it only means "the account is still the one just read".
      const changed = this.store.changeMemberLoginEmail(
        params.memberId,
        email,
        credential.password_scrypt,
        now,
      );
      if (changed === "stale") {
        return serviceError(
          409,
          "this member's sign-in changed while saving; reload and try again",
        );
      }
      if (changed === "taken") {
        return serviceError(409, `${email} was just taken by another account`);
      }
      this.store.markPasswordResetsUsedForMember(params.memberId, now);
    } else {
      this.store.saveLabMember({ ...member, email, updated_at: now });
    }
    const updated = this.store.getLabMember(params.memberId) ?? { ...member, email };
    this.recordAudit({
      type: "lab_member.login_email_changed",
      actor: params.actorId,
      details: {
        member_id: params.memberId,
        name: member.name,
        from_email: previous,
        to_email: email,
        had_sign_in: Boolean(credential),
      },
    });
    return {
      ok: true,
      status: 200,
      payload: {
        member: updated,
        email,
        previous_email: previous,
        had_sign_in: Boolean(credential),
      },
    };
  }

  /**
   * Remove one member's record and everything that named them.
   *
   * Distinct from a merge, which is the right tool whenever the person still exists somewhere on
   * the roster: a merge keeps their history under the surviving id, and this does not keep it at
   * all. So this is for rows that should never have been people -- an import artefact, a test row,
   * a duplicate with nothing worth folding in -- and the audit line carries the whole record
   * because, exactly as with a merge, there is no undo and an id alone would not be enough to put
   * back what went.
   *
   * Three refusals, none of them overridable:
   *
   * `self` -- an admin deleting their own record signs themselves out of the tool they are holding
   * and leaves the lab one admin short, and the recovery for it is a database edit.
   *
   * `head professor` -- the escalation path terminates at them (see escalateStaleNudges, which
   * 409s without one), so deleting them silently breaks every important nudge in the system rather
   * than failing anywhere visible.
   *
   * `sign-in credential` -- an account somebody can still log into is an account somebody is still
   * using, whatever the roster says about them. This is the one refusal a caller can lift, with
   * `force`, because an admin retiring a real departed account is the case it would otherwise
   * block; lifting it is recorded in the audit line.
   */
  deleteLabMember(params: {
    memberId: string;
    actorId: string;
    force?: boolean;
  }): AdminBotServiceResponse<{
    deleted_id: string;
    deleted_name: string;
    removed: Record<string, number>;
  }> {
    const member = this.store.getLabMember(params.memberId);
    if (!member) {
      return serviceError(404, "member not found");
    }
    const refusal = this.refuseMemberDeletion(member, params.actorId, params.force === true);
    if (refusal) {
      return serviceError(refusal.status, refusal.message);
    }
    const now = new Date().toISOString();
    const hadCredential = Boolean(this.store.getCredentialByMemberId(member.id));
    // Sessions first and through the revoke path rather than the purge, so a signed-in browser
    // stops working by the route that records that it did -- same order as the merge.
    this.store.revokeSessionsForMember(member.id, now);
    reconcileBirthdayEvent(this.calendarProposalDeps, member, true);
    const removed = this.store.purgeMemberReferences(member.id);
    this.store.deleteLabMember(member.id);
    this.recordAudit({
      type: "lab_member.deleted",
      actor: params.actorId,
      details: {
        member_id: member.id,
        removed,
        forced: params.force === true,
        had_credential: hadCredential,
        // The whole record, for the same reason the merge keeps one: this has no undo.
        deleted_record: member,
      },
    });
    return {
      ok: true,
      status: 200,
      payload: { deleted_id: member.id, deleted_name: member.name, removed },
    };
  }

  /**
   * The shared refusal, so the single delete and the bulk purge cannot drift apart on who is safe
   * to remove. Returns the reason, or undefined when the member may go.
   */
  private refuseMemberDeletion(
    member: AdminBotLabMember,
    actorId: string,
    force: boolean,
  ): { status: number; message: string } | undefined {
    if (member.id === actorId) {
      return { status: 400, message: "an admin cannot delete their own member record" };
    }
    const headProfessorId = this.resolveSettings().head_professor_member_id?.trim();
    if (headProfessorId && member.id === headProfessorId) {
      return {
        status: 409,
        message: "the head professor cannot be deleted while nudge escalation points at them",
      };
    }
    // Not liftable with force: the only way back from no maintainer is a database edit.
    if (
      adminBotIsMaintainer(member.privilege_level) &&
      leavesNoMaintainer(this.store.listLabMembers(), { removedIds: [member.id] })
    ) {
      return { status: 409, message: LAST_MAINTAINER_REFUSAL };
    }
    if (!force && this.store.getCredentialByMemberId(member.id)) {
      return {
        status: 409,
        message:
          "this member has a sign-in credential; delete it deliberately with force if the account is genuinely retired",
      };
    }
    return undefined;
  }

  /**
   * The roster rows carrying no address of any kind, and whether each may be deleted.
   *
   * "No email" means all three columns blank *and* no alternates: `email` is the identity the lab
   * keys a person by, but a bulk-imported row routinely has only a `correspondence_email` or a
   * `calendar_email`, and treating those rows as address-less would delete people the lab can
   * still write to. Checked against the same trio `sendMemberNudge` would try, so "we cannot reach
   * this person" and "this row is a candidate" are the same question.
   *
   * A read, so it is safe to call from the page that offers the delete -- the preview and the
   * purge run the same walk, and the purge takes nothing from the caller but the confirmation.
   */
  listMembersWithoutEmail(actorId: string): AdminBotServiceResponse<{
    deletable: Array<{ id: string; name: string; attached_rows: number }>;
    blocked: Array<{ id: string; name: string; reason: string }>;
  }> {
    const deletable: Array<{ id: string; name: string; attached_rows: number }> = [];
    const blocked: Array<{ id: string; name: string; reason: string }> = [];
    for (const member of this.store.listLabMembers()) {
      if (memberHasAnyEmail(member)) {
        continue;
      }
      const refusal = this.refuseMemberDeletion(member, actorId, false);
      if (refusal) {
        blocked.push({ id: member.id, name: member.name, reason: refusal.message });
        continue;
      }
      deletable.push({
        id: member.id,
        name: member.name,
        // Counted from the notification table alone rather than every owned table: it is the one
        // that accumulates on a row nobody has ever signed into, so it is what an admin is
        // actually deciding to throw away.
        attached_rows: this.store.listMemberNotifications(member.id).length,
      });
    }
    return { ok: true, status: 200, payload: { deletable, blocked } };
  }

  /**
   * Delete every member the lab has no address for.
   *
   * Never forces. The single delete takes `force` because an admin naming one person has looked at
   * that person; a sweep has not, and a credentialed row is exactly the one this must not take --
   * on this roster the row with no email and a password is the shared `admin` login, which a bulk
   * "delete everyone we cannot email" would otherwise remove. Those come back in `blocked` for an
   * admin to handle one at a time.
   *
   * `dryRun` is the default. This is not undoable and it is not small, so the caller has to ask
   * for the write explicitly.
   */
  deleteMembersWithoutEmail(params: {
    actorId: string;
    dryRun?: boolean;
  }): AdminBotServiceResponse<{
    deleted: Array<{ id: string; name: string }>;
    blocked: Array<{ id: string; name: string; reason: string }>;
    removed: Record<string, number>;
    dry_run: boolean;
  }> {
    const dryRun = params.dryRun !== false;
    const listed = this.listMembersWithoutEmail(params.actorId);
    if (!listed.ok) {
      return listed;
    }
    const { deletable, blocked } = listed.payload;
    const deleted: Array<{ id: string; name: string }> = [];
    const removed: Record<string, number> = {};
    if (!dryRun) {
      for (const candidate of deletable) {
        // Through the single delete rather than around it, so the guards are re-checked against
        // the state this loop is leaving behind rather than the snapshot it started from.
        const result = this.deleteLabMember({ memberId: candidate.id, actorId: params.actorId });
        if (!result.ok) {
          blocked.push({ id: candidate.id, name: candidate.name, reason: result.error.message });
          continue;
        }
        deleted.push({ id: candidate.id, name: candidate.name });
        for (const [key, count] of Object.entries(result.payload.removed)) {
          removed[key] = (removed[key] ?? 0) + count;
        }
      }
      this.recordAudit({
        type: "lab_members.purged_without_email",
        actor: params.actorId,
        details: { deleted: deleted.length, blocked: blocked.length, removed },
      });
    }
    return {
      ok: true,
      status: 200,
      payload: {
        deleted: dryRun ? deletable.map(({ id, name }) => ({ id, name })) : deleted,
        blocked,
        removed,
        dry_run: dryRun,
      },
    };
  }

  /**
   * Record what somebody thought of one surface.
   *
   * Any principal may write one, including an anonymous caller: the widget sits behind a login
   * today, but refusing unauthenticated feedback would mean the first public surface to carry it
   * silently drops every rating. What an anonymous row cannot do is accumulate -- it keys on the
   * feature alone, so the last one stands (see adminBotFeedbackId).
   *
   * The rating is validated rather than clamped. A 0 or a 7 means the caller and this service
   * disagree about the scale, and quietly turning it into a 1 or a 5 would put a number nobody
   * chose into the average.
   */
  recordFeedback(input: {
    featureId: string;
    rating: number;
    comment?: string;
    githubFile?: string;
    memberId?: string;
    memberName?: string;
  }): AdminBotServiceResponse<{ entry: AdminBotFeedbackEntry }> {
    const featureId = input.featureId.trim();
    if (!featureId) {
      return serviceError(400, "feedback needs a feature id");
    }
    if (
      !Number.isInteger(input.rating) ||
      input.rating < adminBotFeedbackMinRating ||
      input.rating > adminBotFeedbackMaxRating
    ) {
      return serviceError(
        400,
        `rating must be a whole number from ${adminBotFeedbackMinRating} to ${adminBotFeedbackMaxRating}`,
      );
    }
    const now = new Date().toISOString();
    const id = adminBotFeedbackId(featureId, input.memberId);
    const existing = this.store.listFeedback(featureId).find((entry) => entry.id === id);
    const comment = input.comment?.trim().slice(0, adminBotFeedbackCommentMax);
    const entry: AdminBotFeedbackEntry = {
      id,
      feature_id: featureId,
      rating: input.rating,
      ...(comment ? { comment } : {}),
      ...(input.githubFile ? { github_file: input.githubFile } : {}),
      ...(input.memberId ? { member_id: input.memberId } : {}),
      ...(input.memberName ? { member_name: input.memberName } : {}),
      // Kept from the first submission: "when did this person first tell us" is the question a
      // changed rating should not be able to reset.
      submitted_at: existing?.submitted_at ?? now,
      updated_at: now,
    };
    this.store.saveFeedback(entry);
    this.recordAudit({
      type: "feedback.recorded",
      ...(input.memberId ? { actor: input.memberId } : {}),
      details: { feature_id: featureId, rating: input.rating, has_comment: Boolean(comment) },
    });
    return { ok: true, status: 200, payload: { entry } };
  }

  /**
   * Every verdict, and the per-surface summary over them.
   *
   * Worst-rated first: the list exists to find what is not working, and a table sorted by feature
   * name buries that under whatever happens to start with an A.
   */
  listFeedback(featureId?: string): AdminBotServiceResponse<{
    entries: AdminBotFeedbackEntry[];
    summaries: AdminBotFeedbackSummary[];
  }> {
    const entries = this.store.listFeedback(featureId);
    return {
      ok: true,
      status: 200,
      payload: { entries, summaries: summarizeAdminBotFeedback(entries) },
    };
  }

  // Self-service profile edit for a member principal. Only the whitelisted profile fields are
  // writable here; privilege_level/access_overrides/status/email are governance-owned and never
  // accepted from the member's own request so a member cannot escalate their own access.
  /**
   * A member editing their own record.
   *
   * Every field this writes is stamped `member`, which is what the adoption rate counts. The stamp
   * comes from the route's authentication, not from the body -- a client cannot claim authorship of
   * a field by asking to.
   */
  updateOwnProfile(
    memberId: string,
    input: Record<string, unknown>,
    // Defaults to the member writing their own record, which is what this route is for. The route
    // overrides it on a "view as" session, where the same form is being filled in by an admin --
    // see profileWriteOrigin in the server. The whitelist of editable fields is unchanged either
    // way: impersonation grants the admin the member's reach, not more than it.
    origin: AdminBotWriteOrigin = { source: "member", actor: memberId },
  ): AdminBotServiceResponse<AdminBotLabMember> {
    const existing = this.store.getLabMember(memberId);
    if (!existing) {
      return serviceError(404, "member not found");
    }
    for (const field of SELF_PROFILE_PRIVILEGED_FIELDS) {
      if (input[field] !== undefined) {
        return serviceError(400, `${field} cannot be changed from a self profile update`);
      }
    }
    if (
      input.arr_reviewer_qualified !== undefined &&
      typeof input.arr_reviewer_qualified !== "boolean"
    ) {
      return serviceError(400, "Choose whether you are a qualified ARR reviewer");
    }
    const patch: Partial<AdminBotLabMemberInput> = {};
    for (const field of SELF_PROFILE_EDITABLE_FIELDS) {
      if (input[field] !== undefined) {
        (patch as Record<string, unknown>)[field] = input[field];
      }
    }
    // Validate the changed fields, not unrelated imported values. The upsert already merges
    // stored fields; resending a legacy malformed intake link must not block a new CV URL.
    const changedFields = patch as Record<string, unknown>;
    const storedFields = existing as unknown as Record<string, unknown>;
    for (const field of SELF_PROFILE_EDITABLE_FIELDS) {
      if (JSON.stringify(changedFields[field]) === JSON.stringify(storedFields[field])) {
        delete changedFields[field];
      }
    }
    const saved = this.upsertLabMember(
      {
        ...patch,
        id: memberId,
        name: patch.name ?? existing.name,
        privilege_level: existing.privilege_level,
      },
      origin,
    );
    // The member has just answered; anything still chasing them for an answer they have now given
    // is noise. Retracted here rather than only on the next sweep so the bell, the dashboard card
    // and the toast all go quiet on the save that fixed them, which is when the member is looking.
    if (saved.ok) {
      this.retractSettledProfileNudges(memberId);
    }
    return saved;
  }

  /**
   * Close out profile reminders the member has since acted on.
   *
   * A notification is a point-in-time copy of a sentence, not a live view of the gap that produced
   * it, and nothing used to take one back. So a member who filled in the last blank kept the unread
   * copy forever: the bell stayed lit, the dashboard card stayed up, `popNotification` re-toasted it
   * on every new session, and -- because profile reminders are filed `important` -- escalateStaleNudges
   * eventually group-DMed the head professor to chase somebody who had already done it. That is the
   * "my profile says 100% and it still tells me it is incomplete" report, and the 100% was right.
   *
   * Marked read rather than deleted. Read is the watermark every one of those readers already
   * honours, and the member keeps the record of what they were asked and when -- which is the half
   * of a notification log that is worth keeping.
   */
  private retractSettledProfileNudges(memberId: string): void {
    const member = this.store.getLabMember(memberId);
    if (!member) {
      return;
    }
    // Both halves, because one message can carry both and it is filed once. Still-outstanding gaps
    // leave their notification alone: this retracts what is settled, it does not mark things read.
    const stillMissing = missingMandatoryProfileFields(member).length > 0;
    const stillShort =
      isAdminBotFullMember(member) &&
      countTimelineEntries(member).total < adminBotTimelineEntryTarget;
    if (stillMissing || stillShort) {
      return;
    }
    const readAt = new Date().toISOString();
    for (const notification of this.store.listMemberNotifications(memberId)) {
      if (notification.kind !== "profile" || notification.resolved_at) {
        continue;
      }
      // Resolved as well as read: one already opened still has to say the gap is closed.
      this.store.saveMemberNotification({
        ...notification,
        read_at: notification.read_at ?? readAt,
        resolved_at: readAt,
      });
    }
  }

  // Creates or edits a paper on behalf of the member themselves, so authors can file and maintain
  // their own submissions without an admin. Ownership is checked against the *stored* record, so a
  // member cannot take over someone else's paper by adding their own name to the authors they send.
  upsertOwnPaper(
    memberId: string,
    input: Record<string, unknown>,
  ): AdminBotServiceResponse<AdminBotPaperRecord> {
    const member = this.store.getLabMember(memberId);
    if (!member) {
      return serviceError(404, "member not found");
    }
    for (const field of OWN_PAPER_PRIVILEGED_FIELDS) {
      if (input[field] !== undefined) {
        return serviceError(400, `${field} cannot be set from a member paper update`);
      }
    }
    const paperId = typeof input.id === "string" ? input.id.trim() : "";
    if (!paperId) {
      return serviceError(400, "paper id is required");
    }
    const existing = this.store.getPaper(paperId);
    if (existing && !this.memberOwnsPaper(member, existing)) {
      return serviceError(403, "members can only edit papers they authored");
    }
    const patch: Record<string, unknown> = {};
    for (const field of OWN_PAPER_EDITABLE_FIELDS) {
      if (input[field] !== undefined) {
        patch[field] = input[field];
      }
    }
    // Checked on the move into "accept" only, so a paper accepted before this rule existed can
    // still have its other fields saved. Read from the stored slots, never from the request: the
    // links are evidence the author files separately, and the decision cannot vouch for itself.
    if (
      patch.venue_decision === "accept" &&
      existing?.venue_decision !== "accept" &&
      !isAdminBotPaperAcceptanceUnblocked(this.store.listPaperSlots(paperId))
    ) {
      return serviceError(400, adminBotPaperAcceptanceNeedsOverleafReason);
    }
    return this.upsertPaper(
      {
        ...existing,
        ...(patch as Partial<AdminBotPaperRecordInput>),
        // A text-only edit replaces the list; inherited links must not override its names.
        author_links:
          patch.author_links !== undefined
            ? (patch.author_links as AdminBotPaperRecordInput["author_links"])
            : patch.authors !== undefined
              ? undefined
              : existing?.author_links,
        id: paperId,
        title: typeof patch.title === "string" ? patch.title : (existing?.title ?? ""),
        authors: Array.isArray(patch.authors)
          ? (patch.authors as string[])
          : (existing?.authors ?? []),
        current_step: (patch.current_step ??
          existing?.current_step ??
          "brainstorming_docs") as AdminBotPaperStep,
        artifacts: { ...existing?.artifacts, ...(patch.artifacts as AdminBotPaperArtifactLinks) },
        // Stamped once, on the create. Re-stamping on every edit would let the last member to
        // touch a shared paper claim it.
        submitted_by_member_id: existing?.submitted_by_member_id ?? memberId,
      },
      { source: "member", actor: memberId },
    );
  }

  // A member owns a paper they filed, or one that names them in `authors`. Author entries are free
  // text, so an id or email matches outright while a bare name only counts when it is unambiguous
  // on the roster — otherwise two people sharing a name would inherit each other's edit rights.
  /**
   * Whose paper is this?
   *
   * Everyone who wrote it, not whoever filed it. `author_links` is the answer somebody recorded
   * when they picked the author, and it is checked first because it is the only one of these that
   * is not a guess. The name matching below it survives for papers written before the picker
   * existed -- it is why the first save on an old paper quietly links it, after which this method
   * never has to guess about that paper again.
   */
  labSharingInvites() {
    return new LabSharingInvites(
      this.store,
      (member, paper) => this.memberOwnsPaper(member, paper),
      (proposal) => this.createProposal(proposal),
    );
  }

  labSharing() {
    // The name counts read once per request rather than once per paper asked about: each read
    // checks the roster's row version, and the list read asks about every paper.
    let counts: Map<string, number> | undefined;
    return new LabSharingService(
      this.store,
      (member, paper) => {
        counts ??= this.rosterNameCounts();
        const held = counts;
        return memberOwnsPaper(member, paper, (name) => held.get(name) ?? 0);
      },
      () => this.allPapersSnapshot(),
    );
  }

  /**
   * Every paper record, parsed once per change to the papers table rather than on every read. A
   * full listPapers() parses each paper's whole payload (about a megabyte on the live lab), and the
   * Collaborate tab and the collaborator schedules each did that per request. Ordered by title like
   * listPapers(). Shared between callers: never edit a record or the array in place.
   */
  allPapersSnapshot(): readonly AdminBotPaperRecord[] {
    return this.readModels.get("all-papers", this.store.rowVersion?.(["adminbot_papers"]), () =>
      this.store.listPapers(),
    );
  }

  /** The meeting check-in link (kernel/service.meeting-checkins.ts). */
  meetingCheckins() {
    return new MeetingCheckinService(
      this.store,
      (event) => this.recordAudit(event),
      this.options.now,
      () => this.resolveSettings().meeting_minimum_minutes ?? 0,
    );
  }

  private checkinCalendarSync: Promise<AdminBotMeetingCheckinCalendarReport> | undefined;
  private checkinCalendarReport: AdminBotMeetingCheckinCalendarReport | undefined;

  /** One pass over the lab calendar's check-in links; a second caller joins the one running. */
  syncMeetingCheckinCalendar(
    read: CheckinCalendarReader,
    probe: (url: string) => Promise<boolean>,
  ): Promise<AdminBotMeetingCheckinCalendarReport> {
    this.checkinCalendarSync ??= syncCheckinCalendar({
      service: this,
      store: this.store,
      audit: (event) => this.recordAudit(event),
      now: this.options.now ?? (() => new Date()),
      calendarId: resolveLabCalendar().id,
      read,
      probe,
      previous: this.checkinCalendarReport,
    })
      .then((report) => {
        this.checkinCalendarReport = report;
        return report;
      })
      .finally(() => {
        this.checkinCalendarSync = undefined;
      });
    return this.checkinCalendarSync;
  }

  /** What the last pass found; undefined until the first one after a start. */
  meetingCheckinCalendarReport(): AdminBotMeetingCheckinCalendarReport | undefined {
    return this.checkinCalendarReport;
  }

  /** The member Travel tab: conference RSVPs, trips and the opt-in location sharing. */
  labTravel() {
    return new LabTravelService(
      this.store,
      () => this.deadlineReadModel(DEADLINE_VENUES),
      this,
      (event) => this.recordAudit(event),
      this.options.now,
    );
  }

  listOwnedPapers(member: AdminBotLabMember): AdminBotPaperRecord[] {
    const counts = this.rosterNameCounts();
    return this.store
      .listPapers()
      .filter((paper) => memberOwnsPaper(member, paper, (name) => counts.get(name) ?? 0));
  }

  memberOwnsPaper(member: AdminBotLabMember, paper: AdminBotPaperRecord): boolean {
    const counts = this.rosterNameCounts();
    return memberOwnsPaper(member, paper, (name) => counts.get(name) ?? 0);
  }

  /**
   * How many roster members carry each folded name. Ownership asks this once per paper, and a
   * page asks about every paper, so filtering the roster each time was papers x members; it is
   * counted once and kept until the roster changes.
   */
  private rosterNameCounts(): Map<string, number> {
    return this.readModels.get(
      "roster-name-counts",
      this.store.rowVersion?.(["adminbot_lab_members"]),
      () => rosterNameCounts(this.store.listLabMembers()),
    );
  }

  // Records a member reading one onboarding step. Members act only on their own checklist, so the
  // caller's id is the record we touch -- there is no step-id path that reaches anyone else's.
  acknowledgeOwnOnboardingStep(
    memberId: string,
    stepId: string,
  ): AdminBotServiceResponse<{ onboarding: AdminBotMemberOnboarding }> {
    const member = this.store.getLabMember(memberId);
    if (!member) {
      return serviceError(404, "member not found");
    }
    if (!member.onboarding) {
      return serviceError(404, "member has no onboarding checklist");
    }
    const onboarding = acknowledgeOnboardingStep(
      member.onboarding,
      stepId,
      new Date().toISOString(),
    );
    if (!onboarding) {
      return serviceError(404, "onboarding step not found");
    }
    this.store.saveLabMember({ ...member, onboarding, updated_at: new Date().toISOString() });
    return { ok: true, status: 200, payload: { onboarding } };
  }

  /**
   * The signed-in member's active projects, each with its open work counted per lane.
   *
   * Ownership is `memberOwnsPaper`, the same rule the write path enforces, so the list never shows
   * a paper its reader could not edit. Hiding a paper is a per-viewer browser preference and is
   * deliberately not applied here: it would hide the paper from every coauthor too.
   */
  listMyProjects(
    memberId: string,
    nowIso?: string,
  ): AdminBotServiceResponse<{ projects: AdminBotMyProjectSummary[] }> {
    const member = this.store.getLabMember(memberId);
    if (!member) {
      return serviceError(404, "member not found");
    }
    const now = nowIso ? new Date(nowIso) : new Date();
    const dataset = this.deadlineReadModel(DEADLINE_VENUES);
    const projects = this.store
      .listPapers()
      .filter((paper) => this.memberOwnsPaper(member, paper) && isProjectActive(paper, now))
      .map((paper) =>
        summarizeProject(
          paper,
          this.store.listPaperSlots(paper.id),
          this.store.listSocialDrafts(paper.id),
          // A held conference's talk items are obsolete, not missing (paper-queue.ts).
          { conferenceOver: isPaperConferenceOver(paper, dataset, now) },
        ),
      )
      .toSorted((left, right) => (left.deadline ?? "9999").localeCompare(right.deadline ?? "9999"));
    return { ok: true, status: 200, payload: { projects } };
  }

  /**
   * Every project in the lab, for the admins' Lab Projects page. The route is admin-only; the rows
   * carry no credentials, off-roster emails or prose (workflows/papers/lab-projects.ts).
   */
  listLabProjects(nowIso?: string): AdminBotServiceResponse<{ projects: AdminBotLabProject[] }> {
    const now = nowIso ? new Date(nowIso) : new Date();
    const { projects, papers } = this.readModels.get(
      "lab-projects",
      this.labProjectsVersion(),
      () => this.buildLabProjectsModel(now),
    );
    // Status is the only field that moves with the clock (a quiet project turns dormant), so the
    // cached rows are re-dated here, and a row is copied only when its status actually changed.
    return {
      ok: true,
      status: 200,
      payload: {
        projects: projects.map((project) => {
          const paper = papers.get(project.paper_id);
          const status = paper ? labProjectStatus(paper, now) : project.status;
          return status === project.status ? project : { ...project, status };
        }),
      },
    };
  }

  /** What the Lab Projects list is built from; undefined when the store keeps no counters. */
  labProjectsVersion(): string | undefined {
    return this.store.rowVersion?.(LAB_PROJECT_TABLES);
  }

  private buildLabProjectsModel(now: Date) {
    const papers = this.store.listPapers();
    // One read per table instead of two queries per paper: on the live lab that was over a
    // thousand synchronous SQLite reads per request, on NFS, blocking every other request.
    const projects = this.withPaperTables(() =>
      buildLabProjects({
        papers,
        roster: this.store.listLabMembers(),
        slots: (paperId) => this.paperRows().listPaperSlots(paperId),
        drafts: (paperId) => this.paperRows().listSocialDrafts(paperId),
        weeklyUpdates: this.store.listPaperWeeklyUpdates(),
        helpRequests: this.store.listHelpRequests(),
        now,
      }),
    );
    return { projects, papers: new Map(papers.map((paper) => [paper.id, paper])) };
  }

  // Case-insensitive relevance match of a member's research focus against paper metadata.
  listPapersRelevantToMember(
    memberId: string,
  ): AdminBotServiceResponse<{ papers: AdminBotPaperRecord[] }> {
    const member = this.store.getLabMember(memberId);
    if (!member) {
      return serviceError(404, "member not found");
    }
    const needles = memberRelevanceNeedles(member);
    const papers = this.store.listPapers().filter((paper) => paperMatchesNeedles(paper, needles));
    return { ok: true, status: 200, payload: { papers: papers.map(paperForResponse) } };
  }

  /**
   * `origin` names the person, not the paper.
   *
   * This used to record `actor: paper.id` -- the audit row said which paper changed and had no
   * room left to say who changed it, so "a member updated their paper and I cannot see it on my
   * side" was unanswerable from the trail. The paper id moves into `details` where it always
   * belonged, and the actor becomes the member the route authenticated.
   */
  upsertPaper(
    paper: AdminBotPaperRecordInput,
    origin: AdminBotWriteOrigin = {},
  ): AdminBotServiceResponse<AdminBotPaperRecord> {
    const validation = validatePaper(paper);
    if (validation) {
      return serviceError(400, validation);
    }
    const existing = this.store.getPaper(paper.id);
    // The arXiv password lives on its slot, whose read is redacted; see paper-response.ts.
    const refusal = withheldArtifactWriteError(paper.artifacts, existing?.artifacts);
    if (refusal) {
      return serviceError(400, refusal);
    }
    const settings = this.resolveSettings();
    const now = new Date().toISOString();
    const headProfessorMemberId =
      paper.reminder?.head_professor_member_id ??
      existing?.reminder?.head_professor_member_id ??
      settings.head_professor_member_id;
    const stored: AdminBotPaperRecord = {
      ...(existing ? withoutTimeline(existing) : {}),
      ...withoutTimeline(paper),
      // Written only by syncPapersFromOpenReview, after this write. A client echoing a record
      // back must not be able to forge or reset what the sync last applied.
      openreview_sync: existing?.openreview_sync,
      // Both name lists are trimmed and de-blanked on write rather than on read. The stage sweep
      // matches authors by name and an empty row would look like an author nobody can resolve,
      // which reads as "this paper has no lab member on it" -- the one state that stops the chase.
      // The author list, resolved to people. `authors` is regenerated from the links rather than
      // stored alongside them, so the printed spelling and the identities behind it cannot drift;
      // a caller that sent only names gets whatever the roster can unambiguously name linked for
      // them, which is what repairs every paper filed before the picker existed.
      ...(() => {
        const links = buildAuthorLinks({
          ...(paper.author_links ? { links: paper.author_links } : {}),
          names: paper.authors,
          priorLinks: existing?.author_links,
          roster: this.store.listLabMembers(),
        });
        return {
          author_links: fillNewExternalProfiles(links, existing?.author_links, (key) =>
            this.store.externalSocials.lookup(key),
          ),
          authors: authorNamesFromLinks(links),
        };
      })(),
      // Stored in the shape the Slack channel name is read off directly, so `proj-<alias>` is
      // knowable from the record without transforming it at the point of use. validatePaper has
      // already refused anything this cannot normalize, so the fallback here only ever handles the
      // deliberate clear ("" removes the alias).
      ...(paper.alias === undefined
        ? {}
        : { alias: adminBotNormalizePaperAlias(paper.alias) ?? undefined }),
      ...(paper.started_on === undefined
        ? {}
        : { started_on: String(paper.started_on).trim() || undefined }),
      ...(paper.feedback_givers === undefined
        ? {}
        : { feedback_givers: normalizeNameList(paper.feedback_givers) }),
      // Trimmed on write like the name lists, so "cleared" is an empty string rather than a field
      // holding a newline that reads as filled in everywhere it is checked.
      ...(paper.author_roles === undefined ? {} : { author_roles: paper.author_roles.trim() }),
      // Empty form values deliberately clear a prior answer. The HTML controls use "" for their
      // "Not said" option; normalize that to an absent record field so consumers never have to
      // distinguish an empty answer from no answer.
      ...(paper.accepted_venue === undefined
        ? {}
        : { accepted_venue: normalizeOptionalString(paper.accepted_venue) }),
      ...(paper.accepted_year === undefined
        ? {}
        : {
            accepted_year:
              (paper.accepted_year as unknown) === "" ? undefined : paper.accepted_year,
          }),
      ...(paper.is_archival === undefined
        ? {}
        : {
            is_archival: (paper.is_archival as unknown) === "" ? undefined : paper.is_archival,
          }),
      ...(paper.presentation_type === undefined
        ? {}
        : {
            presentation_type:
              (paper.presentation_type as unknown) === "" ? undefined : paper.presentation_type,
          }),
      artifacts: {
        ...existing?.artifacts,
        // Older clients combined track and format. Preserve the track before a format edit
        // replaces that legacy value; an explicit new track (including blank) still wins.
        ...(existing?.artifacts?.publication_track === undefined &&
        (existing?.presentation_type === "main" || existing?.presentation_type === "findings")
          ? { publication_track: existing.presentation_type }
          : {}),
        ...paper.artifacts,
      },
      checks: {
        ...existing?.checks,
        ...paper.checks,
      },
      reminder: {
        ...existing?.reminder,
        ...paper.reminder,
        escalation_after_business_days:
          paper.reminder?.escalation_after_business_days ??
          existing?.reminder?.escalation_after_business_days ??
          settings.paper_escalation_business_days,
        ...(headProfessorMemberId ? { head_professor_member_id: headProfessorMemberId } : {}),
      },
      created_at: existing?.created_at ?? now,
      updated_at: now,
    };
    this.store.savePaper(stored);
    this.store.externalSocials.remember(stored.id, stored.author_links);
    this.recordAudit({
      type: "paper.upserted",
      // Automation and the importer still write papers with nobody to name; those keep an absent
      // actor rather than borrowing the paper's id, so "unattributed" stays visibly unattributed.
      ...(origin.actor ? { actor: origin.actor } : {}),
      details: {
        paper_id: paper.id,
        current_step: paper.current_step,
        author_count: paper.authors.length,
      },
    });
    // The moment an acceptance lands on the record, whoever put it there. `acceptancesToAnnounce`
    // reads these back. A paper filed already accepted is somebody entering their back catalog, so
    // only a paper that was here before can become accepted.
    if (existing && !acceptedVenueOf(existing) && acceptedVenueOf(stored)) {
      this.recordAudit({
        type: "paper.accepted",
        ...(origin.actor ? { actor: origin.actor } : {}),
        details: { paper_id: stored.id, venue: acceptedVenueOf(stored) },
      });
    }
    // Only when somebody is named. A row whose member_id is blank answers nothing this table is
    // for, and it would quietly inflate any count of who has touched a paper.
    if (origin.actor) {
      this.recordUpdateEvents({
        subject: "paper",
        slotIds: [paperRecordSlotId(paper.id)],
        memberId: origin.actor,
        source: origin.source ?? "import",
        at: now,
      });
    }
    this.syncConferenceChannel(stored);
    return { ok: true, status: 200, payload: paperForResponse(stored) };
  }

  /**
   * One paper's evidence slots, every one of the 23, stored or not.
   *
   * The blanks are part of the answer: the card is a checklist, and a checklist that only lists
   * the boxes somebody already ticked is not one.
   */
  /**
   * One paper's evidence slots, every one of the 25, stored or not.
   *
   * The blanks are part of the answer: the card is a checklist, and a checklist that only lists
   * the boxes somebody already ticked is not one. Credentials come back only for an author of the
   * paper or an admin.
   */
  listPaperSlots(
    paperId: string,
    viewer?: { memberId?: string; isAdmin?: boolean; personalEntriesOnly?: boolean },
  ): AdminBotServiceResponse<{
    paper: AdminBotPaperRecord;
    slots: AdminBotPaperSlotRecord[];
    drafts: AdminBotSocialDraftRecord[];
    consents: AdminBotSocialConsentRecord[];
    attendees: AdminBotConferenceAttendeeRecord[];
    reimbursements: AdminBotPaperReimbursementRecord[];
    /** The venue ladder, in order, with the mail that closed each rung. */
    paperflow_stages: AdminBotPaperflowStageView[];
    /** Who wrote what about their own week, newest week first. */
    weekly_updates: AdminBotPaperWeeklyUpdate[];
    cycle_closed: boolean;
    missing_acceptance_details: string[];
    /** Absent until the paper is accepted with all four acceptance details in. */
    conference_key?: string;
    my_trip?: AdminBotConferenceTripRecord;
    /** The mega deck and Quick Pointers links the slides field points at, for the first author. */
    talk_materials: AdminBotTalkMaterialsView;
  }> {
    const paper = this.store.getPaper(paperId);
    if (!paper) {
      return serviceError(404, "paper not found");
    }
    const drafts = this.store.listSocialDrafts(paperId);
    const stored = this.store.listPaperSlots(paperId);
    // The roll-call, not the stored rows: every author appears on the card as `unknown` until
    // somebody answers for them, so "who is going" is a list to work down rather than an empty box
    // nobody remembers to fill. See workflows/papers/conference-attendance.ts.
    const attendees = this.conferenceRollCall(paper);
    const reimbursements = this.store.listPaperReimbursements(paperId);
    const entitled = Boolean(
      viewer?.isAdmin || (viewer?.memberId && this.memberOwnsPaperId(viewer.memberId, paper)),
    );
    const tripKey = paperConferenceKey(paper);
    // Only ever the reader's own. What a colleague needs paid for is between them and the admins,
    // and a card that leaked it would be doing so on every paper they share.
    const myTrip =
      tripKey && viewer?.memberId
        ? canonicalConferenceTrips(this.store.listConferenceTrips()).find(
            (trip) => trip.conference_key === tripKey && trip.member_id === viewer.memberId,
          )
        : undefined;
    return {
      ok: true,
      status: 200,
      payload: {
        paper: paperForResponse(paper),
        slots: redactPaperSlots(paperSlotRows(paperId, stored, drafts), entitled),
        drafts,
        consents: drafts.flatMap((draft) => this.store.listSocialConsents(draft.id)),
        attendees,
        reimbursements: viewer?.personalEntriesOnly
          ? reimbursements.filter((r) => r.member_id === viewer.memberId)
          : reimbursements,
        paperflow_stages: this.paperflowStageViews(paper, stored),
        // Carried on the same read as the rest of the cycle: the card opens once and the weekly
        // log is part of what "this paper right now" means, so a second fetch would only add a
        // second thing that can be stale.
        weekly_updates: this.store.listPaperWeeklyUpdates({
          paperId,
          ...(viewer?.personalEntriesOnly ? { memberId: viewer.memberId } : {}),
        }),
        cycle_closed: isCycleClosed({
          paper,
          slots: stored,
          drafts,
          attendees,
          reimbursements,
        }),
        missing_acceptance_details: missingAcceptanceDetails(paper),
        // The conference this paper is going to, and what the reader said about their own trip to
        // it. Keyed off the paper's own accepted venue and year rather than the deadline dataset:
        // the card is the only place this is asked now, and the paper is what the reader is
        // looking at. A person with three papers at one venue answers once -- the key is the same
        // for all three, so the second card opens already filled in.
        ...(tripKey ? { conference_key: tripKey } : {}),
        ...(myTrip ? { my_trip: myTrip } : {}),
        talk_materials: this.talkMaterialsFor(this.resolvePaperSlotOwner(paper, "first_author")[0]),
      },
    };
  }

  /** The deck and Quick Pointers links for one author's research, with every fallback applied. */
  private talkMaterialsFor(memberId: string | undefined): AdminBotTalkMaterialsView {
    const member = memberId ? this.store.getLabMember(memberId) : undefined;
    return resolveTalkMaterials(this.options.talkMaterials ?? emptyTalkMaterialsConfig, [
      member?.research_branch,
      ...(member?.research_topics ?? []),
    ]);
  }

  /**
   * The venue ladder for one paper: every stage, in order, and what closed it.
   *
   * All five rungs are returned whether or not they have happened, for the same reason the slot
   * read returns blanks -- the card is a picture of the whole cycle, and one that only listed the
   * rungs already climbed would keep growing as the paper progressed, which reads as the venue
   * inventing new requirements rather than the paper moving through known ones.
   */
  private paperflowStageViews(
    paper: AdminBotPaperRecord,
    slots: AdminBotPaperSlotRecord[],
  ): AdminBotPaperflowStageView[] {
    const evidence = this.store.listPaperflowEvidence(paper.id);
    const now = new Date();
    const open = openPaperflowStage({
      paper,
      slots,
      evidence,
      now,
      conferenceOver: isPaperConferenceOver(paper, this.deadlineReadModel(DEADLINE_VENUES), now),
    });
    return adminBotPaperflowStages.map((stage) => {
      const closed = evidence.find((row) => row.stage === stage);
      const definition = adminBotPaperflowStageRegistry[stage];
      const view: AdminBotPaperflowStageView = {
        stage,
        label: definition.label,
        node: definition.node,
        // Three states, never two: "closed", "this is the one we are waiting on", and "not yet
        // reached". Collapsing the last two would make a paper that has not been submitted look
        // like a paper whose decision is overdue.
        state: closed ? "closed" : open?.stage === stage ? "waiting" : "upcoming",
      };
      if (closed?.recorded_at) {
        view.closed_at = closed.recorded_at;
      }
      if (closed?.subject) {
        view.closed_by_subject = closed.subject;
      }
      if (closed?.recorded_by) {
        view.closed_by = closed.recorded_by;
      }
      return view;
    });
  }

  /**
   * Write one slot on one paper.
   *
   * `status` is never taken from the caller -- applyPaperSlotWrite derives it from the value, so
   * "provided" always means something was actually provided. Ownership is the same rule the paper
   * itself uses: an admin writes any paper, a member writes one they filed or are named on.
   */
  setPaperSlot(params: {
    paperId: string;
    slot: string;
    input: AdminBotPaperSlotInput;
    memberId: string;
    privileged: boolean;
    /** The writer is a PI approver the host names (api/routes/guards.ts `canGivePiReview`). */
    piApprover?: boolean;
    /** The write comes from an admin's "view as" session rather than the writer's own. */
    viewAs?: boolean;
  }): AdminBotServiceResponse<{ slot: AdminBotPaperSlotRecord }> {
    const context = this.paperSlotContext(params);
    if (!context.ok) {
      return context.error;
    }
    const piDenial = piReviewSlotDenial({
      slot: params.slot,
      valueText: params.input.value_text,
      memberId: params.memberId,
      headProfessorMemberId: this.resolveSettings().head_professor_member_id,
      piApprover: params.piApprover,
      viewAs: params.viewAs,
    });
    if (piDenial) {
      return serviceError(403, piDenial);
    }
    const impactDenial = piApprovalImpactDenial({
      slot: params.slot,
      done: params.input.done,
      paper: context.paper,
      impactValueText: this.paperRows()
        .listPaperSlots(params.paperId)
        .find((row) => isPaperImpactSlot(row.slot))?.value_text,
    });
    if (impactDenial) {
      return serviceError(409, impactDenial);
    }
    let input = params.input;
    if (isPaperImpactSlot(params.slot)) {
      const impact = paperImpactSlotWrite({
        existingValueText: context.existing.value_text,
        valueText: params.input.value_text,
        memberId: params.memberId,
        headProfessorMemberId: this.resolveSettings().head_professor_member_id,
        privileged: params.privileged,
        now: new Date().toISOString(),
      });
      if (!impact.ok) {
        return serviceError(impact.status, impact.error);
      }
      input = { value_text: impact.valueText };
    }
    const result = applyPaperSlotWrite({
      existing: context.existing,
      input,
      memberId: params.memberId,
      now: new Date(),
    });
    if (!result.ok) {
      return serviceError(400, result.error);
    }
    this.store.savePaperSlot(result.record);
    // Finishing a slot is a change to the paper, so the paper has to say it changed. Without this
    // the checklist advanced while `paper.updated_at` sat still, and every reader that sorts or
    // reports on recency -- the admin's paper card, any "what moved this week" digest -- showed a
    // paper as untouched while its author was working through it.
    const slotWriteAt = result.record.provided_at ?? new Date().toISOString();
    if ((context.paper.updated_at ?? "") < slotWriteAt) {
      this.store.savePaper({ ...context.paper, updated_at: slotWriteAt });
    }
    // The slot row keeps only the latest writer; this keeps all of them. `privileged` is the same
    // flag the ownership check above ran on, so an admin filling in somebody else's slot is
    // recorded as an admin edit and never counts as that author adopting the checklist.
    this.recordUpdateEvents({
      subject: "paper_slot",
      slotIds: [paperSlotId(params.paperId, result.record.slot)],
      memberId: params.memberId,
      source: params.privileged ? "admin" : "member",
      at: result.record.provided_at ?? new Date().toISOString(),
    });
    // Deliberately no value in the audit details: one of these slots holds a credential, and an
    // audit trail is read by more people than the paper is.
    this.recordAudit({
      type: "paper_slot.updated",
      actor: params.memberId,
      details: {
        paper_id: params.paperId,
        slot: result.record.slot,
        status: result.record.status,
      },
    });
    // The evidence just changed, so where the paper is may have changed with it. Done here as well
    // as hourly because the author who has just finished a step is the person most likely to look
    // at the card next, and a stage that lags an hour behind the thing that released it reads as
    // the system not having noticed.
    this.syncOnePaperStage(
      this.store.getPaper(params.paperId) ?? context.paper,
      params.memberId,
      new Date().toISOString(),
      this.nudgeLedgerIndex(),
    );
    return { ok: true, status: 200, payload: { slot: result.record } };
  }

  /**
   * Waive a slot. Admin-only: it is the one way a required artifact stops being required, so it is
   * the one write a member must not be able to make on their own paper.
   *
   * This is also what stops the checklist from deadlocking a paper that legitimately has no poster
   * or gets no submission id -- nothing hard-blocks a step, but a slot left open forever is a
   * standing false claim that somebody still owes something.
   */
  waivePaperSlot(params: {
    paperId: string;
    slot: string;
    reason: string;
    memberId: string;
    /** The route vouches that the writer is a host-named PI approver (`canGivePiReview`). */
    piApprover?: boolean;
    /** The write comes from an admin's "view as" session rather than the writer's own. */
    viewAs?: boolean;
  }): AdminBotServiceResponse<{ slot: AdminBotPaperSlotRecord }> {
    const context = this.paperSlotContext({ ...params, privileged: true });
    if (!context.ok) {
      return context.error;
    }
    // Waiving the PI's yes settles it as surely as ticking it, so it answers to the same gate:
    // otherwise any admin could clear a paper for posting without the PI or a named approver.
    const piDenial = piReviewSlotDenial({
      slot: params.slot,
      memberId: params.memberId,
      headProfessorMemberId: this.resolveSettings().head_professor_member_id,
      piApprover: params.piApprover,
      viewAs: params.viewAs,
    });
    if (piDenial) {
      return serviceError(403, piDenial);
    }
    const result = waivePaperSlot({
      existing: context.existing,
      memberId: params.memberId,
      reason: params.reason,
      now: new Date(),
    });
    if (!result.ok) {
      return serviceError(400, result.error);
    }
    this.store.savePaperSlot(result.record);
    this.recordAudit({
      type: "paper_slot.waived",
      actor: params.memberId,
      details: { paper_id: params.paperId, slot: result.record.slot, reason: params.reason },
    });
    // A waiver settles a slot, so it can release a step exactly as providing the artifact would --
    // which is the point of waiving rather than leaving a genuinely inapplicable slot open.
    this.syncOnePaperStage(
      context.paper,
      params.memberId,
      new Date().toISOString(),
      this.nudgeLedgerIndex(),
    );
    return { ok: true, status: 200, payload: { slot: result.record } };
  }

  /** The ledger's line for a zip a member uploaded in the PaperMentor tab. */
  auditPaperMentorUpload(
    memberId: string,
    upload: Pick<PaperMentorUpload, "id" | "venue" | "check_references">,
  ): void {
    this.recordAudit({
      type: "papermentor.upload_requested",
      actor: memberId,
      details: {
        review_id: upload.id,
        venue: upload.venue,
        check_references: upload.check_references ?? false,
      },
    });
  }

  /**
   * Take in an uploaded review, however it ended: one audit line with its counts, and a
   * notification that sends the uploader back to the tab for the files. Nothing is recorded on any
   * paper -- an upload names none, and the paper's own review step has its own evidence.
   */
  finishPaperMentorUpload(memberId: string, upload: PaperMentorUpload): void {
    const nowIso = upload.finished_at ?? new Date().toISOString();
    const reviewed = upload.status === "reviewed";
    this.recordAudit({
      type: "papermentor.upload_finished",
      actor: memberId,
      details: {
        review_id: upload.id,
        status: upload.status,
        ...(upload.lab_checks?.status === "checked"
          ? {
              lab_check_fails: upload.lab_checks.fail,
              lab_check_suggestions: upload.lab_checks.suggestion,
            }
          : {}),
        ...(reviewed
          ? {
              comments: upload.comments ?? 0,
              critical: upload.by_severity?.critical ?? 0,
              pdf: upload.pdf ?? false,
              ...(upload.references
                ? {
                    references: upload.references.status,
                    references_not_found: upload.references.not_found ?? 0,
                  }
                : {}),
            }
          : {}),
      },
    });
    if (!this.store.getLabMember(memberId)) {
      return;
    }
    const comments = upload.comments ?? 0;
    const references = upload.references;
    const referenceLine =
      references?.status === "checked"
        ? ` ${references.total ?? 0} references checked: ${references.not_found ?? 0} not found, ${references.needs_review ?? 0} to look at.`
        : references
          ? " The references could not be checked."
          : "";
    // The lab checks run before the model review and keep their file when it fails.
    const lab = upload.lab_checks?.status === "checked" ? upload.lab_checks : undefined;
    const labLine = lab
      ? lab.fail
        ? ` Lab checks: ${lab.fail} to fix${lab.suggestion ? `, ${lab.suggestion} suggested` : ""}.`
        : ` Lab checks pass${lab.suggestion ? ` (${lab.suggestion} suggested)` : ""}.`
      : "";
    this.store.saveMemberNotification({
      id: `notif_${randomUUID()}`,
      member_id: memberId,
      kind: "papermentor",
      title: reviewed
        ? `PaperMentor reviewed “${upload.label}”`
        : `PaperMentor could not review “${upload.label}”`,
      body: reviewed
        ? `${comments} comment${comments === 1 ? "" : "s"}.${referenceLine}${labLine} Download the post-review zip${
            upload.pdf ? " and the annotated PDF" : ""
          } from the PaperMentor tab.`
        : `${upload.message ?? "The review did not finish."}${labLine}`,
      tab: "adminbotPaperMentor",
      created_at: nowIso,
    });
  }

  /**
   * Move every paper to the step its evidence has released, and sign up the ones at the PI's gate.
   *
   * The stage half reads `gates` off the slot registry -- see workflows/papers/paper-stage.ts --
   * which has been declared on every slot since the registry existed and, until now, read by
   * nothing. A step is released when every required slot gating it is settled, and a paper is at
   * the furthest released step. Forward only, and never past a step somebody set by hand: the
   * point is to stop a paper sitting at `overleaf_writing` for a month after it was submitted,
   * not to argue with an administrator about where it is.
   *
   * Deliberately not a gate. Nothing here blocks a paper from moving without its evidence -- the
   * stepper stays open, as the slot registry's own note insists -- because a gate deadlocks the
   * paper and the person who could clear it is the one being blocked. This only ever catches a
   * paper up to what it has already proved.
   *
   * The PI half is the other thing a stage change should cause. `pi_approval` is the one slot
   * owned by the head professor, and the nudge pipeline refuses to message her, so a prepared
   * package used to reach the gate with nobody told. Now the paper signs itself up: it appears in
   * her queue on My Desk, and she is told once. Nothing here ticks the box -- prepared is not
   * permission, and that decision stays hers.
   */
  syncPaperStages(
    actor: string,
    options: { nowIso?: string } = {},
  ): AdminBotServiceResponse<{
    advanced: Array<{ paper_id: string; from: string; to: AdminBotPaperStep }>;
    pi_review_requested: string[];
    waiting_on_pi: number;
  }> {
    const now = options.nowIso ? new Date(options.nowIso) : new Date();
    const nowIso = now.toISOString();
    const ledger = this.nudgeLedgerIndex();
    const advanced: Array<{ paper_id: string; from: string; to: AdminBotPaperStep }> = [];
    const requested: string[] = [];
    let waiting = 0;

    for (const paper of this.store.listPapers()) {
      const result = this.syncOnePaperStage(paper, actor, nowIso, ledger);
      if (result.advanced) {
        advanced.push(result.advanced);
      }
      if (result.piReviewRequested) {
        requested.push(paper.id);
      }
      if (result.waitingOnPi) {
        waiting += 1;
      }
    }

    return {
      ok: true,
      status: 200,
      payload: { advanced, pi_review_requested: requested, waiting_on_pi: waiting },
    };
  }

  /**
   * Bring paper records in line with the PI's OpenReview submissions.
   *
   * OpenReview is the ground truth for whether a paper was submitted and what the venue decided,
   * so each paper is matched to the newest evidence about it (forum id first, then title; see
   * openreview-paper-sync.ts) and the record follows: under review fills the submission slots and
   * the venue, an acceptance fills the decision, venue, year, track and presentation, and a
   * rejection withdraws a claimed acceptance.
   *
   * Applied once per observation. The record keeps the fingerprint of what was applied, and an
   * unchanged fingerprint is skipped, so a person who corrects a field afterwards keeps their
   * correction until OpenReview says something new. `dryRun` plans the same changes and writes
   * nothing, which is the report mode.
   */
  syncPapersFromOpenReview(options: {
    evidence: readonly OpenReviewEvidence[];
    dryRun: boolean;
    nowIso?: string;
  }): AdminBotServiceResponse<OpenReviewPaperSyncReport> {
    const nowIso = options.nowIso ?? new Date().toISOString();
    // The citation-watch table is the fallback: the snapshot speaks first, and
    // match() prefers the newer report anyway.
    const evidence = [
      ...options.evidence,
      ...evidenceFromCitationChecks(this.store.listOpenReviewCitationChecks()),
    ];
    const report: OpenReviewPaperSyncReport = {
      dry_run: options.dryRun,
      evidence: evidence.length,
      matched: 0,
      applied: [],
      unchanged: 0,
      kept: [],
      unmatched_submissions: 0,
      stages_closed: [],
      updates: [],
      newly_accepted: [],
    };
    const matchedEvidence = new Set<OpenReviewEvidence>();
    const ledger = this.nudgeLedgerIndex();
    const updates: OpenReviewUpdate[] = [];
    const updatedPapers = new Map<string, { title: string; venue?: string }>();
    for (const paper of this.store.listPapers()) {
      const slots = this.store.listPaperSlots(paper.id);
      const match = matchPaperEvidence(paper, slots, evidence);
      if (!match) {
        continue;
      }
      matchedEvidence.add(match);
      report.matched += 1;
      // Ahead of the fingerprint check: a stage proof is idempotent per (paper, stage), and a
      // paper whose fields were applied long ago still needs its rebuttal rung closed.
      const closedBefore = report.stages_closed.length;
      this.closeOpenReviewProvenStages(paper.id, match, options.dryRun, report);
      const plan = planOpenReviewSync(paper, slots, match, nowIso);
      // Also ahead of the fingerprint check: a deadline opening or a reviewer writing back changes
      // nothing the fingerprint covers.
      const fresh = openReviewUpdatesFor({
        paperId: paper.id,
        evidence: match,
        stagesClosed: report.stages_closed.slice(closedBefore).map((closed) => closed.stage),
        now: new Date(nowIso),
      }).filter((update) => !this.hasNudgeBeenSaid(ledger, "pi_review", update.subject));
      if (fresh.length) {
        updates.push(...fresh);
        updatedPapers.set(paper.id, { title: paper.title, venue: plan.sync.venue });
      }
      if (plan.unchanged) {
        report.unchanged += 1;
        // The fingerprint leaves the camera-ready date out, so a date that appears after the
        // acceptance was recorded is saved here rather than waiting for the next decision.
        const refreshed = options.dryRun ? undefined : refreshedCameraReadyDue(paper, plan);
        if (refreshed) {
          this.store.savePaper({ ...paper, openreview_sync: refreshed });
        }
        continue;
      }
      if (plan.kept) {
        report.kept.push({ paper_id: paper.id, reason: plan.kept });
      }
      const slotNames = [...plan.slotWrites, ...plan.feedbackClosures].map((write) => write.slot);
      if (plan.changes.length || slotNames.length) {
        report.applied.push({
          paper_id: paper.id,
          title: paper.title,
          status: plan.sync.status,
          venue: plan.sync.venue,
          source: plan.sync.source,
          changes: plan.changes,
          slots: slotNames,
        });
      }
      // Read off the record before and after the patch, not off the plan's status: an acceptance
      // the author had already typed in, now confirmed by OpenReview, is not a new one.
      const newlyAccepted =
        !acceptedVenueOf(paper) && Boolean(acceptedVenueOf({ ...paper, ...plan.patch }));
      if (options.dryRun) {
        if (newlyAccepted) {
          report.newly_accepted.push(paper.id);
        }
        continue;
      }
      if (Object.keys(plan.patch).length) {
        const written = this.upsertPaper({
          ...paper,
          ...plan.patch,
          artifacts: { ...plan.patch.artifacts },
        });
        if (!written.ok) {
          report.kept.push({
            paper_id: paper.id,
            reason: `write refused: ${written.error.message}`,
          });
          continue;
        }
      }
      if (newlyAccepted) {
        report.newly_accepted.push(paper.id);
      }
      for (const write of plan.slotWrites) {
        const check = write.url
          ? validateAdminBotPaperSlotUrl(write.slot, write.url)
          : { ok: true as const };
        this.store.savePaperSlot({
          paper_id: paper.id,
          slot: write.slot,
          status: check.ok ? "provided" : "invalid",
          ...(write.url ? { url: write.url } : {}),
          ...(write.value_text ? { value_text: write.value_text } : {}),
          provided_at: nowIso,
          ...(check.ok
            ? {
                validated_at: nowIso,
                verified_by: "openreview" as const,
                verified_at: nowIso,
                ...(write.verified_title ? { verified_title: write.verified_title } : {}),
              }
            : { invalid_reason: check.reason }),
        });
      }
      for (const closure of plan.feedbackClosures) {
        const existing = slots.find((row) => row.slot === closure.slot);
        if (existing) {
          this.store.savePaperSlot({ ...existing, value_text: closure.value_text });
        }
      }
      // Recorded last, on the record as it now stands, so a refused write is retried next pass.
      const current = this.store.getPaper(paper.id) ?? paper;
      this.store.savePaper({ ...current, openreview_sync: plan.sync });
      if (plan.changes.length || slotNames.length) {
        this.recordAudit({
          type: "paper.openreview_synced",
          actor: "openreview",
          details: {
            paper_id: paper.id,
            status: plan.sync.status,
            venue: plan.sync.venue,
            source: plan.sync.source,
            ...(plan.sync.submission_id ? { submission_id: plan.sync.submission_id } : {}),
            ...(plan.sync.reference ? { reference: plan.sync.reference } : {}),
            changes: plan.changes,
            slots: slotNames,
          },
        });
      }
      if (plan.slotWrites.length) {
        this.syncOnePaperStage(current, "openreview", nowIso, ledger);
      }
      if (plan.sync.status === "accepted") {
        this.tellPiOfCameraReady(paper.id, plan.sync.fingerprint, nowIso, ledger);
      }
    }
    report.updates = updates.map(({ paper_id, line }) => ({ paper_id, line }));
    if (!options.dryRun) {
      this.tellPiOfOpenReviewUpdates(updates, updatedPapers, nowIso);
      // Proposals only: each camera-ready reaches the lab calendar once an admin approves it.
      reconcileCameraReadyCalendar(
        this.calendarProposalDeps,
        this.store.listPapers(),
        this.deadlineReadModel(DEADLINE_VENUES),
        new Date(nowIso),
      );
    }
    // Counted per submission, not per report: one paper is usually several e-mails.
    const keyOf = (item: OpenReviewEvidence) => normalizedTitle(item.title) || item.forums[0] || "";
    const matchedKeys = new Set([...matchedEvidence].map(keyOf));
    report.unmatched_submissions = new Set(
      evidence
        .filter((item) => item.source !== "citation_checks")
        .map(keyOf)
        .filter((key) => key && !matchedKeys.has(key)),
    ).size;
    return { ok: true, status: 200, payload: report };
  }

  /**
   * The papers whose acceptance was recorded in the last two weeks, by the sync or by hand.
   *
   * A demo or workshop decision often arrives by mail alone, and an acceptance typed in from that
   * mail is as new to the admins as one OpenReview reported. Reading the audit trail also retries
   * a note Slack refused: the ledger is stamped only on a send, so the next pass finds it again.
   * A paper from an earlier year is left out, because that is old work being filled in.
   */
  acceptancesToAnnounce(nowIso: string = new Date().toISOString()): string[] {
    const since = new Date(
      Date.parse(nowIso) - ACCEPTANCE_ANNOUNCE_DAYS * 24 * 60 * 60 * 1000,
    ).toISOString();
    const year = new Date(nowIso).getUTCFullYear();
    const ids = new Set<string>();
    for (const event of this.store.listAuditEventsSince("paper.accepted", since)) {
      const id = event.details?.paper_id;
      const paper = typeof id === "string" ? this.store.getPaper(id) : undefined;
      const venue = paper ? acceptedVenueOf(paper) : undefined;
      if (!paper || !venue) {
        continue; // deleted, merged, or the acceptance was taken back
      }
      const venueYear = paper.accepted_year ?? Number(/\b20\d{2}\b/u.exec(venue)?.[0] ?? year);
      if (venueYear >= year) {
        ids.add(paper.id);
      }
    }
    return [...ids];
  }

  /**
   * Tell the admins, once per venue, that acceptances were recorded there and the outreach drafts
   * are ready on the Mailing List tab.
   *
   * `paperIds` is `acceptancesToAnnounce`; only venues those papers fall under are considered, so
   * a first run on a deployment with years of accepted papers announces nothing old.
   * Each venue goes through propose (`slack.outreach_ready`), its T1 auto policy and the executor,
   * and is stamped in the say-once ledger only once Slack took it -- a send that failed is reported
   * and audited, not stamped. The proposal's idempotency key is the venue too, so a retry after a
   * crash between the send and the stamp replays the stored result rather than sending twice.
   *
   * Sends no outreach. The note links to the drafts; every one of them still goes out only when an
   * admin sends it from the tab.
   */
  async notifyOutreachReady(options: {
    paperIds: readonly string[];
    /** A Slack channel id for the admins; without one the note is a DM to the head professor. */
    channelId?: string;
    nowIso?: string;
  }): Promise<OutreachReadyReport> {
    const nowIso = options.nowIso ?? new Date().toISOString();
    const report: OutreachReadyReport = { notified: [], skipped: [] };
    const ids = new Set(options.paperIds);
    if (!ids.size) {
      return report;
    }
    const ledger = this.nudgeLedgerIndex();
    const venues = outreachReadyVenues(this.store.listPapers(), ids).filter(
      (venue) => !this.hasNudgeBeenSaid(ledger, "outreach_ready", venue.key),
    );
    if (!venues.length) {
      return report;
    }
    const channelId = options.channelId?.trim();
    const headProfessorId = this.headProfessorMemberId();
    const headProfessorSlack = headProfessorId
      ? this.store.getLabMember(headProfessorId)?.slack_user_id?.trim()
      : undefined;
    const skip = (venue: OutreachReadyVenue, reason: string) => {
      report.skipped.push({ venue: venue.label, reason });
      this.recordAudit({
        type: "outreach_ready.skipped",
        actor: "openreview",
        details: { venue: venue.label, paper_ids: venue.papers.map((paper) => paper.id), reason },
      });
    };
    const target = channelId
      ? { payload: { channel_id: channelId }, label: channelId }
      : headProfessorSlack
        ? { payload: { user_ids: [headProfessorSlack] }, label: headProfessorSlack }
        : undefined;
    const mailingListUrl = `${resolveAdminBotControlUiUrl()}/mailing-list`;
    for (const venue of venues) {
      if (!target) {
        skip(
          venue,
          "no recipient: set ADMINBOT_OUTREACH_READY_SLACK_CHANNEL, or the head professor and their Slack id",
        );
        continue;
      }
      const idempotencyKey = `outreach-ready:${venue.key}`;
      const proposal = this.createProposal({
        type: "slack.outreach_ready",
        summary: `Outreach drafts ready for ${venue.label}`,
        target: { service: "slack", channel: "slack", target: target.label },
        proposed_payload: {
          channel: "slack",
          ...target.payload,
          message: buildOutreachReadyMessage(venue, mailingListUrl),
          venue: venue.label,
          paper_ids: venue.papers.map((paper) => paper.id),
        },
        rationale: `${venue.newly_accepted} new acceptance${venue.newly_accepted === 1 ? " was" : "s were"} recorded at ${venue.label}.`,
        undo_plan:
          "A Slack message cannot be unsent by AdminBot; it only points at drafts, so nothing else to undo.",
        idempotency_key: idempotencyKey,
      });
      if (!proposal.ok) {
        skip(venue, proposal.error.message);
        continue;
      }
      let executed: Awaited<ReturnType<AdminBotService["execute"]>>;
      try {
        executed = await this.execute(proposal.payload.id, {
          dry_run: false,
          idempotency_key: idempotencyKey,
        });
      } catch (error) {
        skip(venue, error instanceof Error ? error.message : String(error));
        continue;
      }
      if (!executed.ok || executed.payload.status !== "executed") {
        skip(venue, executed.ok ? `execution ${executed.payload.status}` : executed.error.message);
        continue;
      }
      // The ledger row names who heard it; a channel is nobody in particular, so it gets a marker.
      this.markNudgeSaid(
        "outreach_ready",
        venue.key,
        channelId ? "__admin_channel__" : (headProfessorId ?? ""),
        nowIso,
      );
      this.recordAudit({
        type: "outreach_ready.notified",
        actor: "openreview",
        action_id: proposal.payload.id,
        details: {
          venue: venue.label,
          paper_ids: venue.papers.map((paper) => paper.id),
          newly_accepted: venue.newly_accepted,
          target: channelId ? "channel" : "head_professor",
        },
      });
      report.notified.push({
        venue: venue.label,
        papers: venue.papers.length,
        target: channelId ? "channel" : "head_professor",
      });
    }
    return report;
  }

  /**
   * Tell the head professor, once per acceptance, that a camera-ready is now on her queue and how
   * many days it has. Before this an acceptance only reached the first author, so the hard
   * deadline was something she found out about rather than something she was told.
   */
  private tellPiOfCameraReady(
    paperId: string,
    fingerprint: string,
    nowIso: string,
    ledger: Map<string, AdminBotNudgeLedgerRecord>,
  ): void {
    const paper = this.store.getPaper(paperId);
    const headProfessorId = this.resolveSettings().head_professor_member_id?.trim();
    if (!paper || !headProfessorId) {
      return;
    }
    const [row] = openReviewPaperQueue(
      [
        {
          paper,
          slots: this.store.listPaperSlots(paperId),
          evidence: this.store.listPaperflowEvidence(paperId),
        },
      ],
      this.deadlineReadModel(DEADLINE_VENUES),
      new Date(nowIso),
    );
    const subject = `camera_ready|${paperId}|${fingerprint}`;
    if (row?.category !== "camera_ready" || this.hasNudgeBeenSaid(ledger, "pi_review", subject)) {
      return;
    }
    const notice = buildCameraReadyNotice(row);
    this.store.saveMemberNotification({
      id: `notif_${randomUUID()}`,
      member_id: headProfessorId,
      kind: "paper_slot",
      title: notice.title,
      body: notice.body,
      tab: "adminbotProfessor",
      created_at: nowIso,
    });
    this.markNudgeSaid("pi_review", subject, headProfessorId, nowIso);
  }

  /**
   * Tell the head professor, in one notification per pass, what OpenReview newly says about the
   * lab's papers. Each line is said once: the subject goes into the say-once ledger as it is told,
   * so the next pass only carries what changed since. Written to her own notifications, like the
   * camera-ready notice, rather than sent anywhere outside AdminBot.
   */
  private tellPiOfOpenReviewUpdates(
    updates: readonly OpenReviewUpdate[],
    papers: ReadonlyMap<string, { title: string; venue?: string }>,
    nowIso: string,
  ): void {
    const headProfessorId = this.resolveSettings().head_professor_member_id?.trim();
    if (!updates.length || !headProfessorId) {
      return;
    }
    const notice = buildOpenReviewUpdatesNotice(updates, papers);
    this.store.saveMemberNotification({
      id: `notif_${randomUUID()}`,
      member_id: headProfessorId,
      kind: "paper_slot",
      title: notice.title,
      body: notice.body,
      tab: "adminbotProfessor",
      created_at: nowIso,
    });
    for (const update of updates) {
      this.markNudgeSaid("pi_review", update.subject, headProfessorId, nowIso);
    }
  }

  /**
   * Close the PaperFlow stages a reply on the author's OpenReview view proves.
   *
   * Strict on purpose: a stage closes on a reply that exists (a released review, an author
   * response, a meta-review, a decision), never because a deadline passed or an invitation is
   * missing. A missed close costs one more nudge; a false close silences the reminder for a
   * rebuttal nobody wrote.
   */
  private closeOpenReviewProvenStages(
    paperId: string,
    evidence: OpenReviewEvidence,
    dryRun: boolean,
    report: OpenReviewPaperSyncReport,
  ): void {
    const evidenced = new Set(this.store.listPaperflowEvidence(paperId).map((row) => row.stage));
    for (const proof of openReviewStageProofs(evidence)) {
      if (evidenced.has(proof.stage)) {
        continue;
      }
      if (!dryRun) {
        const recorded = this.recordPaperflowEvidence({
          paperId,
          stage: proof.stage,
          subject: proof.subject,
          recordedBy: "openreview",
          actor: "openreview",
        });
        if (!recorded.ok || !recorded.payload.recorded) {
          continue;
        }
      }
      report.stages_closed.push({ paper_id: paperId, stage: proof.stage });
    }
  }

  /**
   * One paper's stage and gate, shared by the hourly pass and by every slot write.
   *
   * Called from the write path as well so the card does not spend an hour claiming a paper is
   * where it was before its author finished the step. Idempotent by construction -- an advance
   * that has already happened is not ahead of anything, and the ledger holds the PI's notice to
   * once per prepared package -- so running it twice in a second costs two reads.
   */
  private syncOnePaperStage(
    paper: AdminBotPaperRecord,
    actor: string,
    nowIso: string,
    ledger: Map<string, AdminBotNudgeLedgerRecord>,
  ): {
    advanced?: { paper_id: string; from: string; to: AdminBotPaperStep };
    piReviewRequested?: boolean;
    waitingOnPi?: boolean;
  } {
    const slots = this.store.listPaperSlots(paper.id);
    const out: {
      advanced?: { paper_id: string; from: string; to: AdminBotPaperStep };
      piReviewRequested?: boolean;
      waitingOnPi?: boolean;
    } = {};

    // A closed paper is not on its way anywhere: a rejection re-opens the record at the Overleaf
    // draft, which is a decision somebody makes, not a stage to be advanced into.
    if (!isPaperClosed(paper)) {
      const stage = derivePaperStage(slots);
      if (isStageAhead(paper.current_step, stage.step)) {
        const from = paper.current_step;
        this.store.savePaper({ ...paper, current_step: stage.step, updated_at: nowIso });
        out.advanced = { paper_id: paper.id, from, to: stage.step };
        this.recordAudit({
          type: "paper.stage_advanced",
          actor,
          details: {
            paper_id: paper.id,
            from,
            to: stage.step,
            // The proof, named. This is the whole reason an advance is auditable rather than
            // silent: the answer to "why does this say submission" is these four slots.
            evidence: [...stage.evidence],
            // And of those, the ones something outside the lab's own claim confirmed. Recorded
            // separately rather than as a flag per slot because the question afterwards is "how
            // much of this did we actually check": a paper advanced on four ticked boxes should
            // not read the same as one advanced on three ticks and a file Google confirmed.
            verified: stage.evidence.filter((slot) =>
              slots.some((row) => row.slot === slot && row.verified_at),
            ),
            ...(stage.next ? { next: stage.next, blocking: [...stage.blocking] } : {}),
          },
        });
      }
    }

    if (isPaperClosed(paper) || !isAwaitingPiReview(slots)) {
      return out;
    }
    out.waitingOnPi = true;
    const [row] = piReviewQueue([{ paper, slots }]);
    const headProfessorId = this.resolveSettings().head_professor_member_id?.trim();
    if (!row || !headProfessorId) {
      return out;
    }
    const subject = piReviewLedgerSubject(row);
    if (this.hasNudgeBeenSaid(ledger, "pi_review", subject)) {
      return out;
    }
    const notice = buildPiReviewNotice(row);
    // Written straight to her notifications rather than sent through `sendMemberNudge`, which
    // refuses the head professor outright and is right to: this is not the lab chasing its PI
    // through Slack, it is her own queue on her own page having something in it. The same shape
    // the escalation list uses, for the same reason.
    this.store.saveMemberNotification({
      id: `notif_${randomUUID()}`,
      member_id: headProfessorId,
      kind: "paper_slot",
      title: notice.title,
      body: notice.body,
      tab: "adminbotProfessor",
      created_at: nowIso,
    });
    this.markNudgeSaid("pi_review", subject, headProfessorId, nowIso);
    out.piReviewRequested = true;
    this.recordAudit({
      type: "paper.pi_review_requested",
      actor,
      details: {
        paper_id: paper.id,
        waiting_since: row.waiting_since ?? nowIso,
        package_complete: row.package_complete,
      },
    });
    return out;
  }

  /**
   * File what a connector just created as evidence on the paper it belongs to.
   *
   * The last of the verifiers, and the only one that needs no checking at all: AdminBot published
   * these posts, so the URLs come back from the act itself. A member pasting the link in a week
   * later is the same fact arriving worse -- later, by hand, and only if they remember.
   *
   * Never overwrites. A slot somebody already filled keeps what it has, and a waived one stays
   * waived: this fills a gap, it does not correct anybody.
   */
  private recordExecutedArtifacts(
    proposal: AdminBotStoredProposal,
    artifacts: Record<string, string>,
    nowIso: string,
  ): void {
    if (proposal.type !== "social_media.post_publicly") {
      return;
    }
    const payload = proposal.proposed_payload as { paper?: { id?: string } } | undefined;
    const paperId = payload?.paper?.id;
    if (!paperId || !this.store.getPaper(paperId)) {
      return;
    }
    const stored = this.store.listPaperSlots(paperId);
    for (const slot of ["x_post", "linkedin_post"] as const) {
      const url = artifacts[slot]?.trim();
      if (!url) {
        continue;
      }
      const existing = stored.find((row) => row.slot === slot);
      if (existing && existing.status !== "missing") {
        continue;
      }
      // Checked before it is stored, like anything else that lands in a link slot: the connector
      // built this URL from an id an API returned, and a malformed one should read as invalid
      // rather than sit in the record looking like evidence.
      const check = validateAdminBotPaperSlotUrl(slot, url);
      this.store.savePaperSlot({
        paper_id: paperId,
        slot,
        status: check.ok ? "provided" : "invalid",
        url,
        provided_at: nowIso,
        ...(check.ok
          ? { validated_at: nowIso, verified_by: "adminbot_post" as const, verified_at: nowIso }
          : { invalid_reason: check.reason }),
      });
      this.recordAudit({
        type: "paper_slot.updated",
        actor: "adminbot",
        details: { paper_id: paperId, slot, status: check.ok ? "provided" : "invalid" },
      });
    }
    this.syncOnePaperStage(
      this.store.getPaper(paperId) ?? ({ id: paperId } as AdminBotPaperRecord),
      "adminbot",
      nowIso,
      this.nudgeLedgerIndex(),
    );
  }

  /**
   * Check the evidence that can be checked, and say so on the row.
   *
   * The distinction the whole pass exists for: a slot is *validated* when its value is the right
   * shape -- which `validateAdminBotPaperSlotUrl` has always done, without ever fetching anything
   * -- and *verified* when something outside the lab's own claim says the artifact is really
   * there. Until now every piece of evidence on a paper was somebody's word, including the links:
   * a Drive URL that parses proves a member typed a Drive URL.
   *
   * Three outcomes, and the middle one is the point:
   *
   *   - Found: the row is stamped `verified_by` / `verified_at`, and the stage audit can say which
   *     of the evidence a machine confirmed rather than implying it confirmed all of it.
   *   - Missing: Google returned 404. The file may be absent or hidden from the lab account, so
   *     the row goes `invalid` with a reason to check the URL and sharing, not a claim of deletion.
   *   - Unreadable: no account configured or a network that blinked. Nothing is written. A paper
   *     must never stall because the lab failed to ask.
   *
   * A deployment with no probe wired verifies nothing and reports as much, which is the honest
   * answer for a lab whose Google account this service has never been given.
   */
  async verifyPaperEvidence(
    actor: string,
    options: { nowIso?: string } = {},
  ): Promise<
    AdminBotServiceResponse<{
      verified: Array<{ paper_id: string; slot: AdminBotPaperSlot }>;
      invalidated: Array<{ paper_id: string; slot: AdminBotPaperSlot }>;
      unreadable: Array<{ paper_id: string; slot: AdminBotPaperSlot; reason: string }>;
      /** Confirmed to exist, under a title that does not look like this paper's. */
      mismatched: Array<{ paper_id: string; slot: AdminBotPaperSlot; found_title: string }>;
      checked: number;
    }>
  > {
    const nowIso = options.nowIso ?? new Date().toISOString();
    const verified: Array<{ paper_id: string; slot: AdminBotPaperSlot }> = [];
    const invalidated: Array<{ paper_id: string; slot: AdminBotPaperSlot }> = [];
    const unreadable: Array<{ paper_id: string; slot: AdminBotPaperSlot; reason: string }> = [];
    const mismatched: Array<{ paper_id: string; slot: AdminBotPaperSlot; found_title: string }> =
      [];
    let checked = 0;

    for (const paper of this.store.listPapers()) {
      if (isPaperClosed(paper)) {
        continue;
      }
      for (const row of this.store.listPaperSlots(paper.id)) {
        const retryInvalidDrive =
          row.status === "invalid" && adminBotPaperSlotVerifier[row.slot] === "google_drive";
        const refreshDrive =
          adminBotPaperSlotVerifier[row.slot] === "google_drive" &&
          (retryInvalidDrive ||
            !row.verified_at ||
            Date.parse(nowIso) - Date.parse(row.verified_at) >= 86_400_000);
        const refreshOpenReview =
          row.verified_by === "openreview" &&
          (!row.verified_title ||
            !row.identity_review ||
            Date.parse(nowIso) - Date.parse(row.verified_at ?? "") >= 86_400_000);
        if (
          (row.status !== "provided" && !retryInvalidDrive) ||
          (row.verified_at && !refreshOpenReview && !refreshDrive) ||
          !row.url
        ) {
          continue;
        }
        const check = this.paperEvidenceCheck(row.slot, row.url);
        if (!check) {
          continue;
        }
        if (!check.id) {
          // The link passed the slot's own host and path rules and still names nothing checkable:
          // a URL shape this deployment has not seen, a share link with the id stripped, a venue
          // that is not OpenReview. Not a contradiction -- the shape check accepted it -- so it is
          // reported rather than invalidated.
          unreadable.push({ paper_id: paper.id, slot: row.slot, reason: check.reason });
          continue;
        }
        checked += 1;
        const result = await check.probe(check.id);
        // A member can replace the link while the network request is outstanding.
        const current = this.store
          .listPaperSlots(paper.id)
          .find((entry) => entry.slot === row.slot);
        if (
          !current ||
          current.url !== row.url ||
          current.provided_at !== row.provided_at ||
          current.status !== row.status
        ) {
          continue;
        }
        if (result.status === "found") {
          // Opening the file is the whole test. AdminBot only reads paper evidence, so a Viewer
          // share or an "anyone with the link" share proves the link as well as Editor does.
          if (check.verifier === "google_drive") {
            if ("trashed" in result && result.trashed) {
              this.store.savePaperSlot({
                ...row,
                status: "invalid",
                invalid_reason:
                  "This Drive file is in the trash. Restore it or paste a different link",
                validated_at: undefined,
                verified_by: undefined,
                verified_at: undefined,
              });
              invalidated.push({ paper_id: paper.id, slot: row.slot });
              continue;
            }
          }
          this.store.savePaperSlot({
            ...row,
            ...(retryInvalidDrive
              ? { status: "provided" as const, invalid_reason: undefined, validated_at: nowIso }
              : {}),
            verified_by: check.verifier,
            verified_at: nowIso,
            verified_title: result.title,
            previous_submission_id: result.previous_submission_id,
            identity_review: result.identity_review,
          });
          verified.push({ paper_id: paper.id, slot: row.slot });
          // A title the public record disagrees with is the mistake worth catching -- a link to
          // somebody else's paper -- but it is not proof of one: papers get retitled between
          // submission and posting, and a rename is not a reason to mark a real artifact invalid.
          // Reported for a person to look at, and the row is left alone.
          if (result.title && !adminBotTitlesLookLikeTheSamePaper(result.title, paper.title)) {
            mismatched.push({ paper_id: paper.id, slot: row.slot, found_title: result.title });
          }
          continue;
        }
        if (result.status === "missing") {
          this.store.savePaperSlot({
            ...row,
            status: "invalid",
            invalid_reason: check.missingReason,
            validated_at: undefined,
            verified_by: undefined,
            verified_at: undefined,
          });
          invalidated.push({ paper_id: paper.id, slot: row.slot });
          continue;
        }
        unreadable.push({ paper_id: paper.id, slot: row.slot, reason: result.reason });
      }
    }

    this.recordAudit({
      type: "paper_evidence.verified",
      actor,
      details: {
        checked,
        verified: verified.length,
        invalidated: invalidated.length,
        unreadable: unreadable.length,
        mismatched: mismatched.length,
      },
    });
    return {
      ok: true,
      status: 200,
      payload: { verified, invalidated, unreadable, mismatched, checked },
    };
  }

  /**
   * A read-only check of a pasted Drive link using AdminBot's own Google account.
   *
   * Asks only whether AdminBot can open the file, not whether it can edit it. Every link checked
   * here is one AdminBot reads (a CV, a 1:1 folder, a letters folder) and never writes into, so
   * Viewer access or an "anyone with the link" share is enough. Demanding Editor turned members away
   * for links that already worked.
   */
  async checkDriveAccess(url: string): Promise<
    AdminBotServiceResponse<{
      status: "accessible" | "inaccessible" | "unverified";
      message: string;
    }>
  > {
    const id = adminBotDriveFileId(url);
    if (!id) {
      return serviceError(400, "Enter a Google Drive file or folder link.");
    }
    if (!this.options.driveProbe) {
      return {
        ok: true,
        status: 200,
        payload: {
          status: "unverified",
          message: "AdminBot's Google Drive account is not connected.",
        },
      };
    }
    const result = await this.options.driveProbe(id);
    if (result.status === "found" && !result.trashed) {
      return {
        ok: true,
        status: 200,
        payload: { status: "accessible", message: "AdminBot can open this file." },
      };
    }
    if (result.status === "found") {
      return {
        ok: true,
        status: 200,
        payload: {
          status: "inaccessible",
          message: "This file is in the Drive trash. Restore it or paste a different link.",
        },
      };
    }
    if (result.status === "missing") {
      return {
        ok: true,
        status: 200,
        payload: {
          status: "inaccessible",
          message:
            "AdminBot cannot open this file. Check the link, then either share it with Jinesis.adminbot@gmail.com (Viewer is enough) or set general access to anyone with the link.",
        },
      };
    }
    return {
      ok: true,
      status: 200,
      payload: {
        status: "unverified",
        message:
          "AdminBot could not check access to this file right now. Make sure Jinesis.adminbot@gmail.com or anyone with the link can view it.",
      },
    };
  }

  /**
   * Which check a slot's link is due, if any, and what to say when it comes back empty-handed.
   *
   * One place rather than a branch per verifier in the walk above, because every check has the
   * same shape -- pull an id out of the link, ask the outside world about it, and read the answer
   * under the same three-outcome rule. A verifier this deployment has not wired simply has no
   * probe, and the slot goes unchecked rather than unconfirmed-and-complained-about.
   */
  private paperEvidenceCheck(
    slot: AdminBotPaperSlot,
    url: string,
  ):
    | {
        verifier: AdminBotPaperSlotVerifier;
        probe: AdminBotArtifactProbe;
        id?: string;
        reason: string;
        missingReason: string;
      }
    | undefined {
    switch (adminBotPaperSlotVerifier[slot]) {
      case "google_drive": {
        const probe = this.options.driveProbe;
        return probe
          ? {
              verifier: "google_drive",
              probe,
              ...(adminBotDriveFileId(url) ? { id: adminBotDriveFileId(url) } : {}),
              reason: "no Drive file id in the link",
              missingReason:
                "AdminBot cannot access this Drive file — check the link, then share it with Jinesis.adminbot@gmail.com (Viewer is enough) or set general access to anyone with the link",
            }
          : undefined;
      }
      case "arxiv": {
        const probe = this.options.arxivProbe;
        return probe
          ? {
              verifier: "arxiv",
              probe,
              ...(adminBotArxivId(url) ? { id: adminBotArxivId(url) } : {}),
              reason: "no arXiv id in the link",
              missingReason: "arXiv has no paper with this id — check the link",
            }
          : undefined;
      }
      case "openreview": {
        const probe = this.options.openReviewProbe;
        return probe
          ? {
              verifier: "openreview",
              probe,
              ...(adminBotOpenReviewForumId(url) ? { id: adminBotOpenReviewForumId(url) } : {}),
              // Every other venue: CMT, HotCRP, a conference's own site. There is nothing to ask,
              // and saying so is more useful than silence when somebody reads the run.
              reason: "not an OpenReview submission, so there is nothing to ask",
              // Unreachable in practice -- the OpenReview probe never reports `missing`, because
              // a blind submission is invisible to an anonymous reader. Written out anyway so the
              // day it gains a credentialed mode there is a sentence ready rather than a blank.
              missingReason: "OpenReview has no submission with this id — check the link",
            }
          : undefined;
      }
      default:
        // Including `adminbot_post`: it is written by the thing that did the work, at the moment
        // it did it, so there is nothing for a later pass to go and ask.
        return undefined;
    }
  }

  /** The papers waiting on the head professor's yes, oldest wait first. */
  listPiReviewQueue(): AdminBotServiceResponse<{ papers: PiReviewRow[]; history: PiReviewRow[] }> {
    return this.withPaperTables(() => this.sweepPiReviewQueue());
  }

  private sweepPiReviewQueue(): AdminBotServiceResponse<{
    papers: PiReviewRow[];
    history: PiReviewRow[];
  }> {
    const candidates = this.store
      .listPapers()
      .map((paper) => ({ paper, slots: this.paperRows().listPaperSlots(paper.id) }));
    const open = candidates.filter(({ paper }) => !isPaperClosed(paper));
    const withEvidence = candidates.map((candidate) => ({
      ...candidate,
      evidence: this.paperRows().listPaperflowEvidence(candidate.paper.id),
    }));
    const dataset = this.deadlineReadModel(DEADLINE_VENUES);
    const now = new Date();
    // One list in reading order: anything past its hard deadline first, then camera-ready,
    // safety impact, arXiv, under review and rejections, each by nearest hard deadline
    // (workflows/papers/paper-queue.ts). Rows she marked reviewed leave it for the history.
    const { open: papers, reviewed } = applyPiReviewAcks(
      rankPaperQueue(
        [
          ...paperImpactQueue(open),
          // A previous venue rejection does not cancel an explicit request to review a revision.
          ...paperFeedbackQueue(candidates, now, dataset),
          ...piReviewQueue(open),
          // What OpenReview says each submitted paper needs next, for every venue.
          ...openReviewPaperQueue(withEvidence, dataset, now),
          // Papers headed to a venue whose submission deadline is near: her proofreading clock.
          ...proofreadingPaperQueue(open, dataset, now),
        ],
        now,
      ),
      piReviewAckedKeys(this.store),
    );
    return {
      ok: true,
      status: 200,
      payload: {
        papers,
        // What left the queue as reviewed, resolved or out of date (a held conference's
        // camera-ready, a reviewed feedback request), newest deadline first. Kept for the desk's
        // history toggle, where a reviewed row can be put back.
        history: piReviewHistory([
          ...reviewed,
          ...paperFeedbackHistory(candidates, now, dataset),
          ...openReviewPaperHistory(withEvidence, dataset, now),
        ]),
      },
    };
  }

  /** Marks one My Desk row reviewed, or puts it back (kernel/service.pi-review.ts). */
  setPiReviewAck(
    actor: string,
    input: { key: string; reviewed: boolean },
  ): AdminBotServiceResponse<{ key: string; reviewed: boolean }> {
    return this.withPaperTables(() => {
      const desk = this.sweepPiReviewQueue();
      const rows = desk.ok ? [...desk.payload.papers, ...desk.payload.history] : [];
      return writePiReviewAck(this.store, { ...input, actor, rows, now: new Date().toISOString() });
    });
  }

  /** Shared lookup and permission check behind both slot writes. */
  private paperSlotContext(params: {
    paperId: string;
    slot: string;
    memberId: string;
    privileged: boolean;
  }):
    | { ok: true; paper: AdminBotPaperRecord; existing: AdminBotPaperSlotRecord }
    | { ok: false; error: AdminBotServiceResponse<never> } {
    const paper = this.store.getPaper(params.paperId);
    if (!paper) {
      return { ok: false, error: serviceError(404, "paper not found") };
    }
    if (!isAdminBotPaperSlot(params.slot)) {
      return { ok: false, error: serviceError(400, "unknown slot") };
    }
    if (!params.privileged && !this.memberOwnsPaperId(params.memberId, paper)) {
      return {
        ok: false,
        error: serviceError(403, "members can only edit papers they authored"),
      };
    }
    const stored = this.store
      .listPaperSlots(params.paperId)
      .find((record) => record.slot === params.slot);
    return { ok: true, paper, existing: stored ?? blankPaperSlot(params.paperId, params.slot) };
  }

  private memberOwnsPaperId(memberId: string, paper: AdminBotPaperRecord): boolean {
    const member = this.store.getLabMember(memberId);
    return Boolean(member && this.memberOwnsPaper(member, paper));
  }

  /**
   * Save a social draft, superseding whatever it replaces.
   *
   * The previous approved-or-circulated draft for the same platform is marked `superseded` rather
   * than deleted, because the question "what did they actually agree to" has to stay answerable
   * after somebody regenerates the copy.
   */
  saveSocialDraft(params: {
    paperId: string;
    platform: string;
    body: string;
    model?: string;
    xThread?: unknown;
    memberId: string;
    privileged: boolean;
  }): AdminBotServiceResponse<{ draft: AdminBotSocialDraftRecord }> {
    const paper = this.store.getPaper(params.paperId);
    if (!paper) {
      return serviceError(404, "paper not found");
    }
    if (!params.privileged && !this.memberOwnsPaperId(params.memberId, paper)) {
      return serviceError(403, "members can only edit papers they authored");
    }
    const prepared = prepareSocialDraft(params);
    if (!prepared.ok) {
      return serviceError(400, prepared.message);
    }
    const { draft } = prepared;
    for (const existing of this.store.listSocialDrafts(params.paperId)) {
      if (!socialDraftSupersedes(existing, draft)) {
        continue;
      }
      this.store.saveSocialDraft({
        ...existing,
        status: "superseded",
        superseded_by: draft.id,
      });
    }
    this.store.saveSocialDraft(draft);
    this.recordAudit({
      type: "paper_social_draft.saved",
      actor: params.memberId,
      details: { paper_id: params.paperId, platform: params.platform, draft_id: draft.id },
    });
    return { ok: true, status: 200, payload: { draft } };
  }

  /**
   * Ask the paper's lab-member authors to sign off on a draft.
   *
   * Only authors who resolve to a roster member get a row. AdminBot cannot reach an external
   * coauthor, and a consent row for somebody it can never ask is a draft that can never be
   * approved -- the first author handles those by email, as they already do.
   */
  circulateSocialDraft(params: {
    draftId: string;
    memberId: string;
    privileged: boolean;
  }): AdminBotServiceResponse<{ draft: AdminBotSocialDraftRecord; asked: string[] }> {
    const draft = this.store.listSocialDrafts(undefined, params.draftId)[0];
    if (!draft) {
      return serviceError(404, "draft not found");
    }
    const paper = this.store.getPaper(draft.paper_id);
    if (!paper) {
      return serviceError(404, "paper not found");
    }
    if (!params.privileged && !this.memberOwnsPaperId(params.memberId, paper)) {
      return serviceError(403, "members can only edit papers they authored");
    }
    if (draft.status === "superseded") {
      return serviceError(400, "that draft has been replaced by a newer one");
    }
    const audience = resolveConsentAudience({
      authors: paper.authors,
      roster: this.store.listLabMembers(),
      // The person circulating it does not consent to their own draft.
      exclude: params.memberId,
    });
    const now = new Date().toISOString();
    const existing = new Map(
      this.store.listSocialConsents(draft.id).map((row) => [row.member_id, row]),
    );
    for (const memberId of audience) {
      if (existing.has(memberId)) {
        continue;
      }
      this.store.saveSocialConsent({
        draft_id: draft.id,
        member_id: memberId,
        decision: "pending",
        asked_at: now,
      });
    }
    const circulated: AdminBotSocialDraftRecord = { ...draft, status: "circulated" };
    this.store.saveSocialDraft(circulated);
    this.recordAudit({
      type: "paper_social_draft.circulated",
      actor: params.memberId,
      details: { paper_id: paper.id, draft_id: draft.id, asked: audience.length },
    });
    // Nobody on the roster to ask means nothing to wait for; approve it rather than parking the
    // paper behind a consent round with no participants.
    return {
      ok: true,
      status: 200,
      payload: { draft: this.refreshDraftApproval(circulated), asked: audience },
    };
  }

  /** One author's answer on one draft. Only that author may give it. */
  recordSocialConsent(params: {
    draftId: string;
    memberId: string;
    decision: string;
    comment?: string;
  }): AdminBotServiceResponse<{ draft: AdminBotSocialDraftRecord }> {
    const draft = this.store.listSocialDrafts(undefined, params.draftId)[0];
    if (!draft) {
      return serviceError(404, "draft not found");
    }
    if (params.decision !== "ok" && params.decision !== "changes_requested") {
      return serviceError(400, "decision must be ok or changes_requested");
    }
    const existing = this.store
      .listSocialConsents(draft.id)
      .find((row) => row.member_id === params.memberId);
    if (!existing) {
      return serviceError(403, "you were not asked to review this draft");
    }
    this.store.saveSocialConsent({
      ...existing,
      decision: params.decision,
      decided_at: new Date().toISOString(),
      ...(params.comment?.trim() ? { comment: params.comment.trim() } : {}),
    });
    this.recordAudit({
      type: "paper_social_consent.recorded",
      actor: params.memberId,
      details: { draft_id: draft.id, decision: params.decision },
    });
    return { ok: true, status: 200, payload: { draft: this.refreshDraftApproval(draft) } };
  }

  /** Promote a circulated draft to approved once no consent row is outstanding. */
  private refreshDraftApproval(draft: AdminBotSocialDraftRecord): AdminBotSocialDraftRecord {
    if (draft.status === "superseded" || draft.status === "draft") {
      return draft;
    }
    const state = draftConsentState(this.store.listSocialConsents(draft.id));
    const next: AdminBotSocialDraftRecord = {
      ...draft,
      status: state.approved ? "approved" : "circulated",
    };
    if (next.status !== draft.status) {
      this.store.saveSocialDraft(next);
    }
    return next;
  }

  /** Who is going. Author-provided; nothing here infers travel. */
  setConferenceAttendee(params: {
    paperId: string;
    name: string;
    memberId?: string;
    attending: string;
    actorId: string;
    privileged: boolean;
  }): AdminBotServiceResponse<{ attendee: AdminBotConferenceAttendeeRecord }> {
    const paper = this.store.getPaper(params.paperId);
    if (!paper) {
      return serviceError(404, "paper not found");
    }
    if (!params.privileged && !this.memberOwnsPaperId(params.actorId, paper)) {
      return serviceError(403, "members can only edit papers they authored");
    }
    if (!isAdminBotAttendanceState(params.attending)) {
      return serviceError(400, "attending must be yes, no or unknown");
    }
    const name = params.name.trim();
    if (!name && !params.memberId) {
      return serviceError(400, "an attendee needs a name");
    }
    // Answer the roll-call rather than sit beside it. Typing "Ada Lovelace" into the add box
    // supplies no member id, which would key the answer by name while the roll-call keys the same
    // author by their roster id -- two rows for one person, and a nudge that never stops because
    // the row it is chasing is still unanswered. Matching the author list first means the caller
    // may key an attendee however they know them.
    const key = adminBotAttendeeKey(params.memberId, name);
    const author = expectedConferenceAttendees(paper).find(
      (entry) =>
        entry.attendee_key === key ||
        // The same person spelled rather than linked: a name-keyed write lands on the author whose
        // printed name folds down the same way, whichever key the roll-call gave them.
        (!params.memberId && adminBotAttendeeKey(undefined, entry.name) === key),
    );
    const memberId = params.memberId ?? author?.member_id;
    const attendee: AdminBotConferenceAttendeeRecord = {
      paper_id: params.paperId,
      attendee_key: author?.attendee_key ?? key,
      name: author?.name || name || (this.store.getLabMember(memberId ?? "")?.name ?? ""),
      attending: params.attending,
      ...(memberId ? { member_id: memberId } : {}),
      ...(params.attending === "unknown" ? {} : { confirmed_at: new Date().toISOString() }),
    };
    this.store.saveConferenceAttendee(attendee);
    this.recordAudit({
      type: "paper_attendee.updated",
      actor: params.actorId,
      details: { paper_id: params.paperId, attending: params.attending },
    });
    this.syncConferenceChannel(paper);
    return { ok: true, status: 200, payload: { attendee } };
  }

  /**
   * One paper's attendance roll-call: every author, with whatever answer exists for them.
   *
   * Gated on the conference branch for the same reason the nudge pass is. Before the acceptance
   * details are in nobody has been asked, so materialising a list of unknowns would put a red
   * count on every paper in the lab and describe the acceptance form rather than the travel.
   */
  private conferenceRollCall(paper: AdminBotPaperRecord): AdminBotConferenceAttendeeRecord[] {
    const stored = this.paperRows().listConferenceAttendees(paper.id);
    return isConferenceBranchOpen(paper) ? mergeConferenceAttendance(paper, stored) : stored;
  }

  /**
   * Every conference the lab has an accepted paper at, and who is going to each.
   *
   * The one read that is about a conference rather than a paper. Everything else in the venue
   * cycle is keyed by paper, which answers "who is going to this" but never "who is going to
   * EMNLP" -- and the second is the question somebody actually has, whether they are booking a
   * lab dinner, pairing a first-timer with somebody experienced, or working out who can carry a
   * poster tube. It is derived on read, so there is nothing to keep in sync: a paper accepted this
   * morning is on the roster this morning.
   *
   * Admin-gated at the route. A member sees their own papers' rolls on their own cards; the whole
   * lab's travel is a governance read, and one member's undecided answer is not the rest of the
   * roster's business.
   */
  listConferenceRosters(): AdminBotServiceResponse<{
    conferences: ConferenceAttendanceView[];
  }> {
    const entries = this.withPaperTables(() =>
      this.store
        .listPapers()
        .filter((paper) => isConferenceBranchOpen(paper))
        .map((paper) => ({
          paper,
          attendees: this.paperRows().listConferenceAttendees(paper.id),
        })),
    );
    const conferences = buildConferenceAttendance(entries).map((conference) => ({
      ...conference,
      people: conference.people.map((person) => ({
        ...person,
        avatar_url: person.member_id
          ? this.store.getLabMember(person.member_id)?.avatar_url
          : undefined,
      })),
    }));
    return { ok: true, status: 200, payload: { conferences } };
  }

  /** Admin export: attendance is not a lodging commitment. No free-text travel notes. */
  listConferenceTravelExport() {
    const rosters = this.listConferenceRosters();
    if (!rosters.ok) return rosters;
    const rows = new Map<
      string,
      {
        conference_key: string;
        conference: string;
        member_id: string;
        name: string;
        going_source: string;
        trip_intent: string;
        needs_lodging: boolean | null;
        arrival_on: string;
        departure_on: string;
      }
    >();
    for (const conference of rosters.payload.conferences) {
      for (const person of conference.people.filter((person) => person.attending === "yes")) {
        rows.set(`${conference.key}/${person.attendee_key}`, {
          conference_key: conference.key,
          conference: conference.label,
          member_id: person.member_id ?? "",
          name: person.name,
          going_source: "paper attendance",
          trip_intent: "",
          needs_lodging: null,
          arrival_on: "",
          departure_on: "",
        });
      }
    }
    // Trips answered on the Travel tab are keyed per site ("neuripsparis:2026"), which no paper
    // roster names; the export reads them back as the site the member picked.
    const siteLabels = this.labTravel().siteLabels();
    for (const trip of canonicalConferenceTrips(this.store.listConferenceTrips())) {
      const key = `${trip.conference_key}/member:${trip.member_id}`;
      const existing = rows.get(key);
      // Undecided plans cannot create a Going attendee or a confirmed bed request.
      if (!existing && trip.intent !== "going") continue;
      rows.set(key, {
        conference_key: trip.conference_key,
        conference:
          existing?.conference ?? siteLabels.get(trip.conference_key) ?? trip.conference_key,
        member_id: trip.member_id,
        name: this.store.getLabMember(trip.member_id)?.name ?? trip.member_id,
        going_source: existing
          ? trip.intent === "going"
            ? "paper attendance and personal trip"
            : "paper attendance"
          : "personal trip",
        trip_intent: trip.intent,
        needs_lodging: trip.intent === "going" ? trip.needs_lodging : null,
        arrival_on: trip.arrival_on ?? "",
        departure_on: trip.departure_on ?? "",
      });
    }
    return {
      ok: true as const,
      status: 200,
      payload: {
        rows: [...rows.values()].sort(
          (a, b) =>
            a.conference_key.localeCompare(b.conference_key) || a.name.localeCompare(b.name),
        ),
      },
    };
  }

  private syncConferenceChannel(paper: AdminBotPaperRecord): void {
    const key = paperConferenceKey(paper);
    if (!key) return;
    // Persist the approved proposal before yielding. Slack outages must not fail a paper save;
    // the existing action audit retains failures for retry, and execution deduplicates saves.
    void this.inviteConferenceAttendees(key).catch(() => {});
    // Separately caught: an intro is worth sending even when the channel invite failed.
    void this.introduceConferenceAttendees(key).catch(() => {});
  }

  /** Uses the existing Slack proposal/approval/execution gate. */
  async inviteConferenceAttendees(conferenceKey: string): Promise<
    AdminBotServiceResponse<{
      channel: string;
      invited: number;
      skipped: number;
      failed: number;
    }>
  > {
    const roster = this.listConferenceRosters();
    if (!roster.ok) return roster;
    const conference = roster.payload.conferences.find((entry) => entry.key === conferenceKey);
    if (!conference) return serviceError(404, "accepted conference not found");
    // Use the exact recorded venue/year, never a caller-supplied channel or user ID.
    const venue = conference.venue
      .replace(new RegExp(`\\b${conference.year}\\b`, "gu"), "")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/gu, "-")
      .replace(/^-|-$/gu, "");
    if (!venue) return serviceError(400, "conference venue has no channel name");
    const channel = `conf-${venue}-${conference.year}`;
    let invited = 0,
      skipped = 0,
      failed = 0;
    for (const person of conference.people) {
      const member = person.member_id ? this.store.getLabMember(person.member_id) : undefined;
      if (
        person.attending !== "yes" ||
        !member?.slack_user_id ||
        member.slack_channels?.some((name) => name.replace(/^#/u, "").toLowerCase() === channel)
      ) {
        skipped++;
        continue;
      }
      const proposal = this.createProposal({
        type: "slack.invite_to_channel",
        summary: `Add ${member.name} to #${channel}`,
        target: {
          service: "slack",
          channel: "slack",
          target: channel,
          recipientMemberId: member.id,
        },
        proposed_payload: { channel, user_id: member.slack_user_id },
        rationale: `Confirmed going to ${conference.label} on an accepted paper.`,
        undo_plan: "The member can leave the channel, or an admin can remove them.",
        idempotency_key: `conference-channel:${conference.key}:${member.id}`,
      });
      if (!proposal.ok) {
        failed++;
        continue;
      }
      try {
        const executed = await this.execute(proposal.payload.id, {
          dry_run: false,
          idempotency_key: proposal.payload.idempotency_key,
        });
        if (executed.ok && executed.payload.status === "executed") invited++;
        else failed++;
      } catch {
        failed++;
      }
    }
    return { ok: true, status: 200, payload: { channel, invited, skipped, failed } };
  }

  /**
   * The three-person intro for each Going lab member who has not been introduced at this
   * conference yet: them and the two co-attendees closest to their research (workflows/papers/
   * conference-intros.ts says how the two are picked), with the dates, place and event page.
   *
   * Nothing goes out until three Going members can be reached on Slack -- a pair is a DM, not an
   * introduction -- and then the first intro covers all three of them. Everyone named in an
   * executed intro counts as introduced, so the second and third person of the first trio are not
   * sent the same people again; only somebody who confirms later gets a new group DM.
   *
   * Same gate as the channel invite: proposal, auto policy, execute. An unexecuted earlier attempt
   * whose recipients or text are now stale (a partner withdrew, the days-to-go moved on) is removed
   * and proposed again; one an admin rejected stays rejected.
   */
  async introduceConferenceAttendees(
    conferenceKey: string,
  ): Promise<AdminBotServiceResponse<IntroRunResult>> {
    return this.serializeIntros(() => this.meetups().introduceEventNow(conferenceKey));
  }

  /** The city meetup intro for everyone opted in whose recent sign-in is near `place`. */
  async introduceCityMeetups(place: MeetupPlace): Promise<AdminBotServiceResponse<IntroRunResult>> {
    return this.serializeIntros(() => this.meetups().introduceCityNow(place));
  }

  /**
   * A fresh sign-in location: start the intros it makes possible (an event running in that city,
   * the city meetup). Fire-and-forget from the auth path; failures stay in the action log.
   */
  async onLoginLocated(memberId: string): Promise<void> {
    const work = this.meetups().locatedWork(memberId);
    for (const key of work.events) {
      await this.introduceConferenceAttendees(key).catch(() => {});
    }
    if (work.city) {
      await this.introduceCityMeetups(work.city).catch(() => {});
    }
  }

  /**
   * Hourly: retries every intro that is due, which is how one deferred for somebody's night goes
   * out at their 10:00. Idempotency keys and the pair history make a rerun a no-op otherwise.
   */
  async runMeetupSweep(): Promise<void> {
    const work = this.meetups().sweepWork();
    for (const key of work.events) {
      await this.introduceConferenceAttendees(key).catch(() => {});
    }
    for (const place of work.cities) {
      await this.introduceCityMeetups(place).catch(() => {});
    }
  }

  /** Say hi from the Events tab or Nearby now: serialized with the intros, sharing pair history. */
  async sayHi(memberId: string, input: unknown) {
    return this.serializeIntros(() => this.meetups().sayHiNow(memberId, input));
  }

  /**
   * "stop" or "start" DMed to the bot, matched by the plugin before any model sees it
   * (workflows/members/slack-stop.ts). Unknown Slack users get `matched: false` and the agent
   * answers them as usual; the record is the member's own, so nothing here needs an approval.
   */
  applySlackStop(params: {
    slackUserId: string;
    command: SlackStopCommand;
  }): AdminBotServiceResponse<{ matched: boolean; changed: boolean; reply?: string }> {
    const slackUserId = params.slackUserId.trim();
    if (!slackUserId || (params.command !== "stop" && params.command !== "start")) {
      return serviceError(400, "slack_user_id and command (stop or start) are required");
    }
    const member = this.store
      .listLabMembers()
      .find((candidate) => candidate.slack_user_id?.trim() === slackUserId);
    if (!member) {
      return { ok: true, status: 200, payload: { matched: false, changed: false } };
    }
    const stopped = Boolean(member.slack_stop_at);
    const nowIso = (this.options.now?.() ?? new Date()).toISOString();
    const changed = params.command === "stop" ? !stopped : stopped;
    if (changed) {
      const { slack_stop_at: _cleared, ...rest } = member;
      this.store.saveLabMember(
        params.command === "stop"
          ? { ...member, slack_stop_at: nowIso, updated_at: nowIso }
          : { ...rest, updated_at: nowIso },
      );
      this.recordAudit({
        type: params.command === "stop" ? "member.slack_stopped" : "member.slack_started",
        actor: `slack:${slackUserId}`,
        details: { member_id: member.id },
      });
    }
    return {
      ok: true,
      status: 200,
      payload: {
        matched: true,
        changed,
        reply: slackStopReply(params.command, stopped),
      },
    };
  }

  /** The step-by-step reimbursement prep (kernel/service.reimbursement-steps.ts). */
  reimbursementSteps() {
    return new ReimbursementStepsService({
      store: this.store,
      now: () => this.options.now?.() ?? new Date(),
    });
  }

  /** Poster print batches per conference site (kernel/service.poster-printing.ts). */
  posterPrinting() {
    return new PosterPrintingService({
      store: this.store,
      createProposal: (proposal) => this.createProposal(proposal),
      removePending: (id, request) => this.removePending(id, request),
      execute: (actionId, request) => this.execute(actionId, request),
      setPaperSlot: (params) => this.setPaperSlot(params),
      recordAudit: (event) => this.recordAudit(event),
      ownsPaper: (memberId, paper) => this.memberOwnsPaperId(memberId, paper),
      sites: () => travelConferenceSites(this.deadlineReadModel(DEADLINE_VENUES), "0000-01-01"),
      now: () => this.options.now?.() ?? new Date(),
    });
  }

  /** The member Events tab and the intros behind it. */
  meetups() {
    return new MeetupService(
      this.store,
      this,
      () => this.deadlineReadModel(DEADLINE_VENUES),
      () => this.options.now?.() ?? new Date(),
    );
  }

  /**
   * One intro run at a time, event and city alike. Three people confirming within a second start
   * three runs, and two that each read the history before the other's first delivery lands would
   * send the same people twice; a city run and an event run share the pair history the same way.
   */
  private serializeIntros<T>(task: () => Promise<T>): Promise<T> {
    const run = this.introRuns.catch(() => {}).then(task);
    this.introRuns = run;
    return run;
  }

  private introRuns: Promise<unknown> = Promise.resolve();

  /**
   * One paper's conference, as a trip key.
   *
   * Undefined until the acceptance details are in, which is the same gate the rest of the
   * conference branch uses: before that the paper has no venue to travel to, and asking somebody
   * to book a flight to a decision that has not arrived is noise.
   */

  /**
   * One member signing themselves up for one conference.
   *
   * Always their own row. There is no admin override here and that is deliberate: every field is
   * a statement about the member's own circumstances -- whether they have funding elsewhere, where
   * they are sleeping, whether they need a visa letter -- and an admin filling those in for
   * somebody is the lab inventing answers it will then book against.
   */
  setConferenceTrip(params: {
    conferenceKey: string;
    memberId: string;
    intent: string;
    funding: string;
    needsLodging?: boolean;
    arrivalOn?: string;
    departureOn?: string;
    needsVisaLetter?: boolean;
    paperId?: string;
    notes?: string;
  }): AdminBotServiceResponse<{ trip: AdminBotConferenceTripRecord }> {
    const conferenceKey = canonicalConferenceTripKey(params.conferenceKey);
    if (!conferenceKey) {
      return serviceError(400, "a conference is required");
    }
    if (!this.store.getLabMember(params.memberId)) {
      return serviceError(404, `unknown member ${params.memberId}`);
    }
    if (!isAdminBotConferenceTripIntent(params.intent)) {
      // Not going is deliberately not among them: it is the absence of a row, and a caller asking
      // for it wants withdrawConferenceTrip below.
      return serviceError(400, "intent must be going or undecided");
    }
    if (!isAdminBotConferenceFundingNeed(params.funding)) {
      return serviceError(400, "funding must be none, fee_only, flight_only or full_travel");
    }
    const arrival = params.arrivalOn?.trim();
    const departure = params.departureOn?.trim();
    if (arrival && departure && departure < arrival) {
      // Caught here rather than left to the booking: a reversed span silently widens the lodging
      // window for everybody else on the trip, and nothing downstream would say which row did it.
      return serviceError(400, "the departure date cannot be before the arrival date");
    }
    // A paper that does not exist is a typo or a stale id, and recording it would put a dangling
    // reference on the roster the admin reads before booking.
    if (params.paperId?.trim() && !this.store.getPaper(params.paperId.trim())) {
      return serviceError(404, `unknown paper ${params.paperId.trim()}`);
    }
    const trip: AdminBotConferenceTripRecord = {
      conference_key: conferenceKey,
      member_id: params.memberId,
      intent: params.intent,
      funding: params.funding,
      needs_lodging: Boolean(params.needsLodging),
      needs_visa_letter: Boolean(params.needsVisaLetter),
      updated_at: new Date().toISOString(),
      ...(arrival ? { arrival_on: arrival } : {}),
      ...(departure ? { departure_on: departure } : {}),
      ...(params.paperId?.trim() ? { paper_id: params.paperId.trim() } : {}),
      ...(params.notes?.trim() ? { notes: params.notes.trim() } : {}),
    };
    this.store.saveConferenceTrip(trip);
    this.recordAudit({
      type: "conference_trip.updated",
      actor: params.memberId,
      details: { conference_key: conferenceKey, intent: trip.intent, funding: trip.funding },
    });
    if (trip.intent === "going") {
      // Going is what makes somebody introducible; a third person saying so is what makes a trio.
      const groupKey = this.meetups().groupKeyFor(conferenceKey);
      void this.introduceConferenceAttendees(groupKey).catch(() => {});
    }
    return { ok: true, status: 200, payload: { trip } };
  }

  /**
   * Withdrawing from a conference: the member's row is removed.
   *
   * Deleting rather than storing a third state, because not going is already what an absent row
   * means. Storing it as well would give one fact two spellings, and every count downstream would
   * have to remember to handle both -- the kind of thing that is right the day it is written and
   * wrong the first time somebody adds a query.
   *
   * Idempotent: withdrawing when there is nothing to withdraw is a member saying they are not
   * going, which was already true. Answering 404 would make the page report a failure for a state
   * it successfully arrived at.
   */
  withdrawConferenceTrip(params: {
    conferenceKey: string;
    memberId: string;
  }): AdminBotServiceResponse<{ withdrawn: boolean }> {
    const conferenceKey = canonicalConferenceTripKey(params.conferenceKey);
    if (!conferenceKey) {
      return serviceError(400, "a conference is required");
    }
    if (!this.store.getLabMember(params.memberId)) {
      return serviceError(404, `unknown member ${params.memberId}`);
    }
    // Remove all stored aliases, otherwise an older answer reappears after withdrawal.
    const aliases = this.store
      .listConferenceTrips()
      .filter(
        (trip) =>
          trip.member_id === params.memberId &&
          canonicalConferenceTripKey(trip.conference_key) === conferenceKey,
      );
    const withdrawn = aliases
      .map((trip) => this.store.deleteConferenceTrip(trip.conference_key, params.memberId))
      .some(Boolean);
    if (withdrawn) {
      // Only when something was actually removed: an audit line for a no-op would make the trail
      // say somebody changed their mind when they did not.
      this.recordAudit({
        type: "conference_trip.withdrawn",
        actor: params.memberId,
        details: { conference_key: conferenceKey },
      });
    }
    return { ok: true, status: 200, payload: { withdrawn } };
  }

  /**
   * Queue a cleared reimbursement package for an admin to approve and mail to the funder's office.
   *
   * The HTTP caller verifies the server-issued proof of the generated package, which also binds
   * the claimant named in the forms, before calling this method. Artifacts alone do not establish
   * that the ruleset cleared.
   *
   * Three checks happen here, and each fails closed:
   * - the claimant in the forms must be the signed-in member, so nobody files a claim in
   *   somebody else's name;
   * - DCS internal claimants (UofT employees and students on payroll) file in Concur, per the
   *   lab's UofT reimbursement guide, so nothing is mailed for them -- they get the Concur steps;
   * - the mail itself is a proposal an admin approves, never an immediate send.
   *
   * Reply-to is the member's correspondence address, not the bot's. A finance office that reads
   * this and has a question has to be able to answer the person whose claim it is; a reply landing
   * in a bot mailbox is a question nobody answers, which is the failure mode this whole feature
   * exists to shorten.
   */
  async submitReimbursement(params: {
    funder: AdminBotReimbursementFunder;
    memberId: string;
    artifacts: Array<{ filename: string; data_base64: string }>;
    /** For the subject line: what the claim is about. */
    tripTitle?: string;
    /** The claimant named in the generated forms, as bound by the submission proof. */
    claimantName: string;
    claimantEmail: string;
    /**
     * DCS only. Internal claimants file in Concur; external claimants send the package. The email
     * domain does not decide this (the guide says so), so the claimant states it.
     */
    claimantRoute?: "internal" | "external";
  }): Promise<AdminBotServiceResponse<AdminBotReimbursementSubmitResult>> {
    const member = this.store.getLabMember(params.memberId);
    if (!member) {
      return serviceError(404, `unknown member ${params.memberId}`);
    }
    if (params.artifacts.length === 0) {
      return serviceError(400, "a reimbursement submission needs at least one form attached");
    }
    if (!reimbursementClaimantIsMember(member, params.claimantName, params.claimantEmail)) {
      return serviceError(
        403,
        "This package names a different claimant. Only the person claiming can submit it.",
      );
    }
    if (params.funder === "DCS") {
      if (!params.claimantRoute) {
        return serviceError(
          400,
          "Say whether you are an internal (UofT payroll) or external claimant.",
        );
      }
      if (params.claimantRoute === "internal") {
        return {
          ok: true,
          status: 200,
          payload: { status: "use_concur", instructions: DCS_INTERNAL_CONCUR_STEPS },
        };
      }
    }
    const settings = this.resolveSettings();
    const to =
      params.funder === "MPI-IS"
        ? settings.reimbursement_mpi_email?.trim()
        : settings.reimbursement_dcs_email?.trim();
    if (!to) {
      // Fail closed, like the ruleset: an unset office address is not a reason to fall back to
      // somebody plausible.
      return serviceError(
        400,
        `no reimbursement recipient is configured for ${params.funder}. Set ${
          params.funder === "MPI-IS" ? "reimbursement_mpi_email" : "reimbursement_dcs_email"
        } in settings.`,
      );
    }
    // The correspondence address is the one the member nominated for exactly this -- post about
    // their own affairs -- and falls back to their account address rather than to nothing.
    const replyTo = member.correspondence_email?.trim() || member.email?.trim();
    if (!replyTo) {
      return serviceError(
        400,
        "the claimant has no correspondence or account email, so a reply would have nowhere to go",
      );
    }
    const label = params.tripTitle?.trim() || "travel";
    const proposed = this.createProposal({
      type: "reimbursement.submit",
      summary: `Submit ${member.name}'s ${label} reimbursement to ${params.funder}`,
      proposed_payload: {
        to,
        reply_to: replyTo,
        cc: [replyTo],
        subject: `Reimbursement claim — ${member.name} — ${label}`,
        body: reimbursementSubmissionBody({
          memberName: member.name,
          funder: params.funder,
          label,
          replyTo,
          attachments: params.artifacts.map((artifact) => artifact.filename),
        }),
        attachments: params.artifacts.map((artifact) => ({
          name: artifact.filename,
          data_base64: artifact.data_base64,
        })),
      },
      // One submission per member per claim: a double press must not mail the office twice.
      idempotency_key: `reimbursement:${params.funder}:${member.id}:${label}`,
    });
    if (!proposed.ok) {
      return proposed;
    }
    return {
      ok: true,
      status: 200,
      payload: {
        status: "pending_approval",
        proposal_id: proposed.payload.id,
        to,
        reply_to: replyTo,
      },
    };
  }

  /**
   * One author's reimbursement status on one paper.
   *
   * Status only: the claim itself is filed through the logistics flow, which knows about receipts.
   * This is the lab's answer to "is that person square yet", and every attending author being
   * square is the single condition that closes the paper.
   */
  setPaperReimbursement(params: {
    paperId: string;
    memberId: string;
    status: string;
    actorId: string;
    privileged: boolean;
  }): AdminBotServiceResponse<{ reimbursement: AdminBotPaperReimbursementRecord }> {
    const paper = this.store.getPaper(params.paperId);
    if (!paper) {
      return serviceError(404, "paper not found");
    }
    // Your own row, the paper you authored, or an admin. A reimbursement is somebody's money, so
    // an unrelated member must not be able to declare it settled.
    const isOwn = params.actorId === params.memberId;
    if (!params.privileged && !isOwn && !this.memberOwnsPaperId(params.actorId, paper)) {
      return serviceError(403, "that is not your reimbursement to set");
    }
    if (!isAdminBotReimbursementState(params.status)) {
      return serviceError(400, "unknown reimbursement status");
    }
    const now = new Date().toISOString();
    const existing = this.store
      .listPaperReimbursements(params.paperId)
      .find((row) => row.member_id === params.memberId);
    const reimbursement: AdminBotPaperReimbursementRecord = {
      paper_id: params.paperId,
      member_id: params.memberId,
      status: params.status,
      ...(existing?.submitted_at ? { submitted_at: existing.submitted_at } : {}),
      ...(params.status === "submitted" && !existing?.submitted_at ? { submitted_at: now } : {}),
      ...(params.status === "reimbursed" || params.status === "not_applicable"
        ? { completed_at: existing?.completed_at ?? now }
        : {}),
    };
    this.store.savePaperReimbursement(reimbursement);
    this.recordAudit({
      type: "paper_reimbursement.updated",
      actor: params.actorId,
      details: { paper_id: params.paperId, member_id: params.memberId, status: params.status },
    });
    return { ok: true, status: 200, payload: { reimbursement } };
  }

  /**
   * Every live paper, how much evidence it has, and what is outstanding on it right now.
   *
   * This is the read behind the My Projects & Papers header and the admin sweep: the same
   * computation the nudge pass runs, returned instead of sent. Keeping them on one code path is
   * what makes the button's count honest -- it says what pressing it would actually chase.
   */
  listPaperSlotOverview(
    nowIso?: string,
    viewer?: AdminBotLabMember,
  ): AdminBotServiceResponse<{
    papers: AdminBotPaperSlotOverviewRow[];
  }> {
    return this.withRosterSnapshot(() =>
      this.withPaperTables(() => this.sweepListPaperSlotOverview(nowIso, viewer)),
    );
  }

  private sweepListPaperSlotOverview(
    nowIso?: string,
    viewer?: AdminBotLabMember,
  ): AdminBotServiceResponse<{
    papers: AdminBotPaperSlotOverviewRow[];
  }> {
    const now = nowIso ? new Date(nowIso) : new Date();
    const ledger = this.nudgeLedgerIndex();
    const visible = viewer ? this.listOwnedPapers(viewer) : this.store.listPapers();
    const isConferenceAhead = this.conferenceAheadCheck(now);
    const papers = visible.map((paper) => {
      const stored = this.paperRows().listPaperSlots(paper.id);
      const drafts = this.paperRows().listSocialDrafts(paper.id);
      // Merged, so the header's `unknown` count is the number of authors still owing an answer
      // rather than the number of half-filled rows -- see the note on the card read above.
      const attendees = this.conferenceRollCall(paper);
      const reimbursements = this.paperRows().listPaperReimbursements(paper.id);
      const actionable = actionablePaperSlots(paper, stored, now, drafts, {
        conferenceAhead: isConferenceAhead(paper),
      });
      const progress = paperSlotProgress(paper.id, stored, drafts);
      const lastNudged = actionable
        .map((item) => ledger.get(`paper_slot|${item.subjectId}`)?.last_nudged_at)
        .filter((value): value is string => Boolean(value))
        .toSorted()
        .at(-1);
      const owed = this.resolvePaperSlotOwner(paper, "first_author");
      return {
        paper_id: paper.id,
        title: paper.title,
        ...(paper.venue ? { venue: paper.venue } : {}),
        ...(paper.deadline ? { deadline: paper.deadline } : {}),
        current_step: paper.current_step,
        provided_count: progress.provided,
        required_count: progress.total,
        dormant: isPaperDormant(paper, now),
        closed: isPaperClosed(paper),
        cycle_closed: isCycleClosed({ paper, slots: stored, drafts, attendees, reimbursements }),
        missing_slots: actionable
          .map((item) => item.slot)
          .filter((slot): slot is AdminBotPaperSlot => Boolean(slot)),
        missing_acceptance_details: missingAcceptanceDetails(paper),
        attendance: {
          yes: attendees.filter((row) => row.attending === "yes").length,
          no: attendees.filter((row) => row.attending === "no").length,
          unknown: attendees.filter((row) => row.attending === "unknown").length,
          going: attendees.filter((row) => row.attending === "yes").map((row) => row.name),
        },
        escalating: actionable.some((item) =>
          shouldEscalate(item, ledger.get(`paper_slot|${item.subjectId}`)),
        ),
        ...(owed[0] ? { first_author_member_id: owed[0] } : {}),
        ...(lastNudged ? { last_nudged_at: lastNudged } : {}),
      };
    });
    return { ok: true, status: 200, payload: { papers } };
  }

  /** The ledger as a lookup, keyed the way the sweep asks for it. */
  private nudgeLedgerIndex(): Map<string, AdminBotNudgeLedgerRecord> {
    return new Map(
      this.store
        .listNudgeLedger()
        .map((entry) => [`${entry.domain}|${entry.subject_id}|${entry.member_id}`, entry] as const)
        .flatMap(([key, entry]) => [
          [key, entry] as const,
          // Also indexed without the member, so a caller that only knows the subject (the overview
          // row, which reports the paper rather than one person) can still find the latest stamp.
          [`${entry.domain}|${entry.subject_id}`, entry] as const,
        ]),
    );
  }

  /**
   * Record that a sweep asked somebody about a subject, advancing the count.
   *
   * Every counting sweep stamps identically -- and must, because the count is what
   * `isNudgeDue` reads back to space the next ask and what the escalation pass reads to decide
   * somebody has been asked enough times. Two sweeps that stamp differently would drift apart
   * silently: nothing fails, the cadence just stops meaning the same thing on different domains.
   *
   * The ledger is re-read here rather than passed in, because a caller that indexed the ledger
   * before sending would stamp against counts the send itself has already moved.
   *
   * `snoozed_until` is carried forward deliberately. A snooze is the member's answer, not the
   * sweep's state, so asking again must never quietly clear it.
   */
  private stampNudgeLedger(
    stamps: ReadonlyArray<{ domain: AdminBotNudgeDomain; subjectId: string; memberId: string }>,
    nowIso: string,
  ): void {
    if (stamps.length === 0) {
      return;
    }
    const ledger = this.nudgeLedgerIndex();
    for (const { domain, subjectId, memberId } of stamps) {
      const entry = ledger.get(`${domain}|${subjectId}|${memberId}`);
      this.store.saveNudgeLedgerEntry({
        domain,
        subject_id: subjectId,
        member_id: memberId,
        last_nudged_at: nowIso,
        nudge_count: (entry?.nudge_count ?? 0) + 1,
        ...(entry?.snoozed_until ? { snoozed_until: entry.snoozed_until } : {}),
      });
    }
  }

  /**
   * The shared long-term reminder gate for one member (see adminBotLongTermReminderGate).
   *
   * Every long-term sweep asks this with its own `now` and stamps `longTermReminderStamp` with the
   * same `now` once the member was reached, so the five sweeps keep one clock between them.
   */
  private longTermReminderGate(
    member: AdminBotLabMember,
    kind: AdminBotLongTermReminderKind,
    params: {
      policy: AdminBotEngagementPolicy;
      ledger: Map<string, AdminBotNudgeLedgerRecord>;
      now: Date;
    },
  ): AdminBotLongTermReminderGate {
    return adminBotLongTermReminderGate({
      member,
      kind,
      policy: params.policy,
      lastLongTermReminderAt: params.ledger.get(longTermReminderKey(member.id))?.last_nudged_at,
      now: params.now,
    });
  }

  /** The policy table as settings leave it. */
  private engagementPolicy(): AdminBotEngagementPolicy {
    return resolveEngagementPolicy(this.resolveSettings().engagement_policy);
  }

  /**
   * Whether the engagement policy acts, or only previews (`ADMINBOT_ENGAGEMENT_ENFORCE=1`).
   *
   * Off by default, as the activeness policy ships: the policy reaches groups the old sweep never
   * messaged, so its first live pass is reviewed as a preview before anybody is sent anything. Off,
   * every sweep sends what it sent before the policy existed -- no long-term cycle holds, the ladder
   * reads the sightings it always has, and the never-signed-in reminder runs as before -- while the
   * disengagement sweep reports who the policy would reach under `preview`. Set in the service's
   * environment file, so switching it is an edit and a service restart.
   */
  private engagementEnforced(): boolean {
    return (
      this.options.engagementEnforce ?? process.env.ADMINBOT_ENGAGEMENT_ENFORCE?.trim() === "1"
    );
  }

  /**
   * Active members whose type matches no policy row, so no long-term reminder reaches them.
   *
   * Reported by the disengagement sweep on every pass rather than assumed empty: the gate fails
   * closed for them, and the fix is a roster edit somebody has to be told to make.
   */
  unclassifiedReminderMembers(): string[] {
    return this.store
      .listLabMembers()
      .filter(isActiveRosterMember)
      .filter((member) => !adminBotEngagementAudienceOf(member))
      .map((member) => member.id);
  }

  /**
   * The standing reminder's decision for one member: the planner over the member's own
   * `engagement_reminder` count and `engagement_escalation` stamp, with the shared gate.
   *
   * Alumni get the periodic check-in, everybody else the dormant-login reminder; both are the same
   * ladder underneath. A kind the table turns off disables the planner outright, so the spell is not
   * counted. A cycle hold leaves it enabled: the escalation step goes to the professor rather than
   * the member and is not the member's reminder to ration, and a due member reminder is held by the
   * caller without a stamp.
   */
  private planStandingReminder(
    member: AdminBotLabMember,
    audience: AdminBotEngagementAudience,
    entry: AdminBotEngagementPolicyEntry,
    params: {
      policy: AdminBotEngagementPolicy;
      ledger: Map<string, AdminBotNudgeLedgerRecord>;
      now: Date;
      laddered: boolean;
      lastLoginAt: string | undefined;
      lastEditAt: string | undefined;
    },
  ): {
    decision: EngagementReminderDecision;
    gate: AdminBotLongTermReminderGate;
    engagement: AdminBotMemberEngagement;
    counted: AdminBotNudgeLedgerRecord | undefined;
  } {
    const counted = params.ledger.get(`engagement_reminder|${member.id}|${member.id}`);
    const escalation = params.ledger.get(`engagement_escalation|${member.id}|${member.id}`);
    const engagement = adminBotMemberEngagement(member, {
      lastLoginAt: params.lastLoginAt,
      lastSelfEditAt: params.lastEditAt,
    });
    const gate = this.longTermReminderGate(member, adminBotStandingReminderKind(audience), params);
    const decision = planEngagementReminder({
      policy: { ...entry, enabled: gate.allowed || gate.reason === "cycle" },
      lastActiveAt: engagement.last_active_at,
      sentCount: counted?.nudge_count ?? 0,
      lastNudgedAt: counted?.last_nudged_at,
      escalatedAt: escalation?.last_nudged_at,
      now: params.now,
      laddered: params.laddered,
    });
    return { decision, gate, engagement, counted };
  }

  /**
   * Why the standing reminder must not go to this member at all, or undefined when it may.
   *
   * Asked ahead of the send rather than left to sendMemberNudge: that funnel has no do-not-contact
   * check of its own yet, and a timer is the worst place to find that out. The head professor and
   * the nudge list are checked here as well as there so the preview names the same people the
   * live pass would reach. A broken address comes back with `flag` set: the one refusal an admin
   * can fix, by correcting the roster.
   */
  private standingReminderRefusal(
    member: AdminBotLabMember,
    audience: AdminBotEngagementAudience,
    entry: AdminBotEngagementPolicyEntry,
  ):
    | {
        reason: string;
        flag?: { member_id: string; address: string; problem: "trailing_dot" | "malformed" };
      }
    | undefined {
    if (member.do_not_contact === true || isDoNotContact(member)) {
      return { reason: "member asked not to be contacted" };
    }
    const headProfessorMemberId = this.resolveSettings().head_professor_member_id?.trim();
    if (headProfessorMemberId && member.id === headProfessorMemberId) {
      return { reason: "member is the head professor" };
    }
    if (!adminBotReceivesNudges(member)) {
      return { reason: "member is not on the nudge list" };
    }
    if (entry.channel !== "email") {
      return undefined;
    }
    const address =
      audience === "alumni" ? adminBotAlumniOutreachEmail(member) : adminBotOutreachEmail(member);
    if (!address) {
      return { reason: "member has no correspondence or account email" };
    }
    const problem = adminBotEmailAddressProblem(address);
    return problem
      ? {
          reason: `member's email address is ${problem === "trailing_dot" ? "followed by a stray dot" : "malformed"}`,
          flag: { member_id: member.id, address, problem },
        }
      : undefined;
  }

  /**
   * The say-once ledger: has this subject ever been announced?
   *
   * Distinct from the counting sweeps on purpose. A graduation or a thesis milestone is an event
   * announced once rather than a request repeated until it is answered, so the question is
   * "did we say it" and not "when did we last ask". Looked up by subject alone, because the
   * announcement belongs to the event and not to whoever happened to receive it.
   */
  private hasNudgeBeenSaid(
    ledger: Map<string, AdminBotNudgeLedgerRecord>,
    domain: AdminBotNudgeDomain,
    subjectId: string,
  ): boolean {
    return Boolean(ledger.get(`${domain}|${subjectId}`)?.last_nudged_at);
  }

  /** The write half of `hasNudgeBeenSaid`. Fixed count: a thing said once cannot be said twice. */
  private markNudgeSaid(
    domain: AdminBotNudgeDomain,
    subjectId: string,
    memberId: string,
    nowIso: string,
  ): void {
    this.store.saveNudgeLedgerEntry({
      domain,
      subject_id: subjectId,
      member_id: memberId,
      last_nudged_at: nowIso,
      nudge_count: 1,
    });
  }

  /**
   * Fold one `sendMemberNudge` outcome into a sweep's running result.
   *
   * Returns whether a message actually reached the member, which is the condition every sweep
   * uses to decide whether to stamp the ledger. Keeping that judgement here is the point: a
   * member with no address or no Slack id on file has not been asked, and a sweep that stamped
   * them anyway would count an ask nobody ever received and escalate on it later.
   */
  private absorbNudgeSend(
    result: AdminBotServiceResponse<AdminBotMemberNudgeResult>,
    memberId: string,
    into: { created: AdminBotStoredProposal[]; skipped: AdminBotMemberNudgeSkip[] },
  ): boolean {
    if (!result.ok) {
      into.skipped.push({ member_id: memberId, reason: result.error.message });
      return false;
    }
    into.created.push(...result.payload.created);
    into.skipped.push(...result.payload.skipped);
    return nudgeReachedMember(result.payload, memberId);
  }

  /**
   * The global nudge: one Slack message per person, naming exactly what they owe, across every
   * paper they are on.
   *
   * It composes nothing from caller input and picks nobody -- recipients and text are both derived
   * from state and the registry, which is why it can run from a cron script as well as from an
   * admin's button (same reasoning as sendMandatoryFieldsReminders).
   *
   * The cadence lives in the nudge ledger, keyed by (domain, subject, person). That is what makes
   * "one message instead of four" true rather than aspirational: every gatherer below writes into
   * the same clock, so a person is asked about their poster and their unfilled profile in the same
   * breath and is not asked again about either for three days.
   */
  /**
   * Who currently owes what, batched one message per person.
   *
   * The gathering half of the sweep, split out from the sending half so the same walk can answer
   * "what would go out" without anything going out. That split is the whole point of the manual
   * flow: an admin reads the batches, sees the actual wording, and then decides -- rather than
   * pressing a button that composes and sends in one motion and only afterwards says what it did.
   *
   * Recipients and text are derived entirely from state and the registry. Nothing here reads
   * caller input, which is why the preview is trustworthy: it is not a rehearsal of the send, it
   * is the same computation.
   */
  collectPaperNudgeBatches(nowIso?: string): AdminBotServiceResponse<{
    batches: AdminBotNudgeBatch[];
    papers_considered: number;
  }> {
    return this.withRosterSnapshot(() => this.sweepCollectPaperNudgeBatches(nowIso));
  }

  private sweepCollectPaperNudgeBatches(nowIso?: string): AdminBotServiceResponse<{
    batches: AdminBotNudgeBatch[];
    papers_considered: number;
  }> {
    const now = nowIso ? new Date(nowIso) : new Date();
    const gathered = this.gatherPaperNudges(now);
    const roster = new Map(
      (this.rosterSnapshot ?? this.store.listLabMembers()).map((member) => [member.id, member]),
    );
    const batches = [...gathered.byRecipient.entries()]
      .map(([memberId, groups]) => {
        const member = roster.get(memberId);
        return {
          member_id: memberId,
          member_name: member?.name ?? memberId,
          // Surfaced so the preview can say why somebody will be skipped *before* the send, rather
          // than reporting it afterwards in a list of failures.
          deliverable: Boolean(member?.slack_user_id),
          item_count: [...groups.values()].reduce((total, group) => total + group.items.length, 0),
          paper_titles: [...groups.entries()]
            .filter(([, group]) => !group.heading)
            .map(([title]) => title),
          message: this.composeNudgeMessage(groups, now),
        };
      })
      .toSorted((left, right) => right.item_count - left.item_count);
    return {
      ok: true,
      status: 200,
      payload: { batches, papers_considered: gathered.papersConsidered },
    };
  }

  /** One person's batch as the message they would actually receive. */
  private composeNudgeMessage(groups: Map<string, NudgeGroup>, now: Date): string {
    const controlUiUrl = resolveAdminBotControlUiUrl();
    return buildNudgeMessage({
      groups: [...groups.entries()].map(([title, group]) => ({
        title,
        ...(group.heading ? { heading: group.heading } : {}),
        ...(group.venue ? { venue: group.venue } : {}),
        ...(group.deadline ? { deadline: group.deadline } : {}),
        ...(group.done?.length ? { done: group.done } : {}),
        ...(group.moreItems ? { moreItems: group.moreItems } : {}),
        ...(group.morePapers ? { morePapers: group.morePapers } : {}),
        ...(group.paperId
          ? { url: paperNudgeUrl({ controlUiUrl, paperId: group.paperId, items: group.items }) }
          : {}),
        items: group.items.toSorted((left, right) => left.priority - right.priority),
      })),
      now,
    });
  }

  /**
   * The walk itself: every live paper, everything actionable on it, grouped by who owes it.
   *
   * Filtered against the ledger, so a person who was chased about the same thing two days ago does
   * not appear at all -- the cadence protects people from a repeated manual press exactly as it
   * protected them from a doubled crontab.
   */
  private gatherPaperNudges(now: Date): ReturnType<AdminBotService["sweepPaperNudges"]> {
    return this.withPaperTables(() => this.sweepPaperNudges(now));
  }

  /**
   * Accepted at a known edition of a conference that has not been held. This is what turns on the
   * slides, poster and poster-location asks; a paper with no venue year stays on the normal order,
   * because an old acceptance recorded without one must not start asking for a poster.
   */
  private conferenceAheadCheck(now: Date): (paper: AdminBotPaperRecord) => boolean {
    // Read at most once per sweep, and only when some paper is accepted.
    let dataset: unknown[] | undefined;
    return (paper) =>
      posterPrintConferenceKey(paper) !== undefined &&
      !isPaperConferenceOver(paper, (dataset ??= this.deadlineReadModel(DEADLINE_VENUES)), now);
  }

  private sweepPaperNudges(now: Date): {
    byRecipient: Map<string, Map<string, NudgeGroup>>;
    stamped: Array<{ item: NudgeItem; memberId: string }>;
    papersConsidered: number;
  } {
    let dataset: unknown[] | undefined;
    const ledger = this.nudgeLedgerIndex();
    const papers = this.store.listPapers();
    const byRecipient = new Map<string, Map<string, NudgeGroup>>();
    const stamped: Array<{ item: NudgeItem; memberId: string }> = [];
    const linkProblemsByPaper = this.options.paperLinkProblems?.() ?? new Map<string, string[]>();

    // The cadence is per person as well as per item. Items fall due on their own clocks, so a
    // per-item interval alone lets a gap that opened yesterday send a second message two days after
    // the first. Whoever got this message inside the interval waits, and the new item goes out with
    // the next one.
    const recentlyMessaged = new Set(
      this.store
        .listNudgeLedger()
        .filter(
          (entry) =>
            PAPER_NUDGE_DOMAINS.has(entry.domain) &&
            entry.last_nudged_at &&
            Date.parse(entry.last_nudged_at) > now.getTime() - PAPER_SLOT_NUDGE_INTERVAL_MS,
        )
        .map((entry) => entry.member_id),
    );

    // Read once per paper, on the first item that actually goes out, so a paper nobody is due on
    // costs nothing extra.
    const doneByPaper = new Map<string, NudgeDoneItem[]>();
    let paperDone: () => NudgeDoneItem[] = () => [];
    const lastAskedByPaper = new Map<string, string>();
    const isConferenceAhead = this.conferenceAheadCheck(now);

    const enqueue = (
      memberId: string,
      paper: AdminBotPaperRecord,
      item: NudgeItem,
      options: { once?: boolean } = {},
    ) => {
      const key = `${item.domain}|${item.subjectId}|${memberId}`;
      const entry = ledger.get(key);
      // Read from every open item, not only the ones due now: an item resting on its quiet interval
      // still says this person heard about the paper.
      const paperKey = `${memberId}|${paper.id}`;
      const askedAt = entry?.last_nudged_at;
      if (askedAt && askedAt > (lastAskedByPaper.get(paperKey) ?? "")) {
        lastAskedByPaper.set(paperKey, askedAt);
      }
      if (
        recentlyMessaged.has(memberId) ||
        !isNudgeDue(
          entry,
          now,
          nudgeIntervalMs({
            baseMs: PAPER_SLOT_NUDGE_INTERVAL_MS,
            nudgeCount: entry?.nudge_count ?? 0,
            deadlineBearing: item.deadlineBearing,
            ...(paper.deadline ? { paperDeadline: paper.deadline } : {}),
            now,
          }),
        ) ||
        // Said once: a reminder with nothing to check off would otherwise repeat forever.
        (options.once && Boolean(entry?.last_nudged_at))
      ) {
        return;
      }
      const forMember = byRecipient.get(memberId) ?? new Map();
      const group = forMember.get(paper.title) ?? {
        ...(paper.venue ? { venue: paper.venue } : {}),
        ...(paper.deadline ? { deadline: paper.deadline } : {}),
        paperId: paper.id,
        done: paperDone(),
        items: [],
      };
      const timesAsked = entry?.nudge_count ?? 0;
      group.items.push(timesAsked > 0 ? { ...item, repeat: true, timesAsked } : item);
      forMember.set(paper.title, group);
      byRecipient.set(memberId, forMember);
      stamped.push({ item, memberId });
    };

    for (const paper of papers) {
      if (isPaperDormant(paper, now) || isPaperClosed(paper)) {
        continue;
      }
      const stored = this.paperRows().listPaperSlots(paper.id);
      const drafts = this.paperRows().listSocialDrafts(paper.id);
      paperDone = () => {
        let done = doneByPaper.get(paper.id);
        if (!done) {
          done = paperSlotsAlreadyIn(paper.id, stored, drafts);
          doneByPaper.set(paper.id, done);
        }
        return done;
      };

      const conferenceAhead = isConferenceAhead(paper);
      for (const item of actionablePaperSlots(paper, stored, now, drafts, { conferenceAhead })) {
        for (const memberId of this.resolvePaperSlotOwner(paper, item.owner)) {
          // The slides chase names the recipient's own topic deck rather than a generic one.
          enqueue(
            memberId,
            paper,
            item.slot === "slides"
              ? withTalkSlidesDetail(item, this.talkMaterialsFor(memberId))
              : item,
          );
        }
      }

      // Once the paper is out (or the slides are in): the topic mega deck and Quick Pointers doc.
      // Neither can be checked off, so each is said once and rides along with this paper's batch.
      const firstAuthors = this.resolvePaperSlotOwner(paper, "first_author");
      for (const memberId of firstAuthors) {
        const member = this.store.getLabMember(memberId);
        for (const item of talkMaterialReminders({
          paper,
          stored,
          now,
          config: this.options.talkMaterials ?? emptyTalkMaterialsConfig,
          researchBranch: member?.research_branch,
          researchTopics: member?.research_topics,
        })) {
          enqueue(memberId, paper, item, { once: true });
        }
      }

      // The sheet marks these Incomplete; the first author is the one who can share the project.
      const linkProblems = linkProblemsByPaper.get(paper.id);
      if (linkProblems?.length) {
        for (const memberId of this.resolvePaperSlotOwner(paper, "first_author")) {
          enqueue(memberId, paper, {
            domain: "paper_slot",
            subjectId: `${paper.id}:link_access`,
            owner: "first_author",
            label: "Fix the paper link the PI cannot open",
            detail: linkProblems.join("; "),
            priority: adminBotPaperSlotBranchPriority.core,
            deadlineBearing: false,
          });
        }
      }

      // A circulated draft is waiting on named people, and they are the only ones who can move it.
      for (const draft of drafts) {
        if (draft.status !== "circulated") {
          continue;
        }
        for (const consent of this.store.listSocialConsents(draft.id)) {
          if (consent.decision !== "pending") {
            continue;
          }
          enqueue(consent.member_id, paper, {
            domain: "social_consent",
            subjectId: draft.id,
            owner: "coauthors",
            label: `Sign off on the ${draft.platform === "x" ? "X" : "LinkedIn"} post draft`,
            priority: adminBotPaperSlotBranchPriority.social,
            deadlineBearing: false,
          });
        }
      }

      // The conference half only opens once the acceptance details are in, so a paper nobody has
      // finished recording is not yet asked who is travelling.
      if (!isConferenceBranchOpen(paper)) {
        continue;
      }
      // The whole roll-call, not the rows somebody remembered to add. This is what makes "tell us
      // who is attending" mandatory rather than optional: an accepted paper nobody has answered
      // for produces one line per author here, and keeps producing them until it is answered.
      // Unless the conference has been held: who went is history, not a question.
      dataset ??= this.deadlineReadModel(DEADLINE_VENUES);
      const roll = isPaperConferenceOver(paper, dataset, now)
        ? []
        : mergeConferenceAttendance(paper, this.paperRows().listConferenceAttendees(paper.id));
      for (const attendee of roll) {
        if (attendee.attending !== "unknown") {
          continue;
        }
        for (const memberId of this.resolvePaperSlotOwner(paper, "first_author")) {
          enqueue(memberId, paper, {
            domain: "conference_attendance",
            subjectId: `${paper.id}:${attendee.attendee_key}`,
            owner: "first_author",
            label: `Confirm whether ${attendee.name} is attending`,
            priority: adminBotPaperSlotBranchPriority.venue,
            deadlineBearing: false,
          });
        }
      }
      for (const row of this.paperRows().listPaperReimbursements(paper.id)) {
        if (row.status !== "pending" && row.status !== "submitted") {
          continue;
        }
        enqueue(row.member_id, paper, {
          domain: "paper_reimbursement",
          subjectId: `${paper.id}:${row.member_id}`,
          owner: "first_author",
          label:
            row.status === "pending"
              ? "File your conference reimbursement"
              : "Your reimbursement is submitted and still open",
          priority: adminBotPaperSlotBranchPriority.venue,
          deadlineBearing: false,
        });
      }
    }

    // Time availability is the person's, not the paper's, but it is the same kind of empty slot
    // and the lab plans talks and deadlines around it. It only rides along with a message that is
    // already going out -- it never starts one -- and skips anybody the profile reminder chased
    // within its own interval, so nobody hears about the same gap from two directions in a week.
    if (byRecipient.size > 0) {
      const today = now.toISOString().slice(0, 10);
      let profileRemindedAt: Map<string, number> | undefined;
      for (const [memberId, groups] of byRecipient) {
        const member = this.store.getLabMember(memberId);
        if (
          !member ||
          !isAdminBotFullMember(member) ||
          hasCurrentOrUpcomingAvailability(member, today)
        ) {
          continue;
        }
        profileRemindedAt ??= this.lastMandatoryFieldsReminderByMember();
        if (
          (profileRemindedAt.get(memberId) ?? 0) >
          now.getTime() - MANDATORY_FIELDS_REMINDER_INTERVAL_MS
        ) {
          continue;
        }
        const item: NudgeItem = {
          domain: "profile_field",
          subjectId: "availability",
          owner: "first_author",
          label: "Add your time availability (hours per week, with dates) to your profile",
          detail: `the lab plans talks and deadlines around it; add it on <${resolveAdminBotControlUiUrl()}/time-availability|Time availability>`,
          priority: adminBotPaperSlotBranchPriority.talk + 1,
          deadlineBearing: false,
        };
        if (
          !isNudgeDue(
            ledger.get(`${item.domain}|${item.subjectId}|${memberId}`),
            now,
            PAPER_SLOT_NUDGE_INTERVAL_MS,
          )
        ) {
          continue;
        }
        groups.set(AVAILABILITY_NUDGE_GROUP, {
          heading: "*Your profile* still needs:",
          items: [item],
        });
        stamped.push({ item, memberId });
      }
    }

    // Keep each message short: the cap leaves cut items unstamped so they are still due next time.
    const said = new Set<string>();
    for (const [memberId, groups] of byRecipient) {
      for (const group of groups.values()) {
        const lastAskedAt = lastAskedByPaper.get(`${memberId}|${group.paperId}`);
        if (lastAskedAt) {
          group.lastAskedAt = lastAskedAt;
        }
      }
      const trimmed = trimNudgeBatch(groups, now);
      const kept = [...trimmed.groups.values()];
      for (const group of kept) {
        for (const item of group.items) {
          said.add(`${memberId}|${item.domain}|${item.subjectId}`);
        }
      }
      byRecipient.set(memberId, trimmed.groups);
    }
    const stampedKept = stamped.filter(({ item, memberId }) =>
      said.has(`${memberId}|${item.domain}|${item.subjectId}`),
    );

    return { byRecipient, stamped: stampedKept, papersConsidered: papers.length };
  }

  /**
   * Send the batches. One Slack message per person, whatever they owe and on however many papers.
   *
   * Two callers: the admin's button (a session route, which may narrow the send), and the weekday
   * cron through `/papers/slot-reminder/scheduled-run`, which sends every batch. It used to be
   * manual only, but the schedule existed anyway and was refused every weekday, so the domain went
   * quiet for two months with nobody choosing that. The message is composed entirely from state
   * and the ledger's cooldown decides who is due, so the schedule chooses nothing a person would.
   *
   * `recipientIds` narrows a send to the people an admin picked out of the preview. Omitted, it
   * sends every batch. Either way the batches themselves are recomputed here rather than taken
   * from the caller -- the preview is a view of this computation, never an input to it.
   */
  async sendPaperSlotNudges(
    actor: string,
    options: { recipientIds?: string[] } = {},
  ): Promise<AdminBotServiceResponse<AdminBotMemberNudgeResult & { papers_considered: number }>> {
    const now = new Date();
    const { byRecipient, stamped, papersConsidered } = this.gatherPaperNudges(now);
    const chosen = options.recipientIds?.length ? new Set(options.recipientIds) : undefined;

    if (byRecipient.size === 0) {
      return {
        ok: true,
        status: 200,
        payload: { created: [], skipped: [], papers_considered: papersConsidered },
      };
    }

    const created: AdminBotStoredProposal[] = [];
    const skipped: AdminBotMemberNudgeSkip[] = [];
    const delivered = new Set<string>();
    for (const [memberId, groups] of byRecipient) {
      if (chosen && !chosen.has(memberId)) {
        continue;
      }
      const result = await this.sendMemberNudge(
        {
          channel: "slack",
          recipient_member_ids: [memberId],
          message: this.composeNudgeMessage(groups, now),
          kind: "paper_slot",
          title: EVIDENCE_NUDGE_TITLE,
          tab: "myWork",
          // Important: a missing submission link or camera-ready is the kind of gap that costs a
          // paper its venue, and the deadline does not move because nobody read the DM.
          important: true,
        },
        actor,
        // Each paper in the message carries its own link to the page its gaps are filled in on,
        // so the bare portal address under them would be a fourth link to a less useful place.
        // A message about exactly one missing item takes a one-tap answer; one about several
        // would leave a single ✅ meaning nothing in particular, so those take a reply instead.
        {
          appendPortalLink: false,
          askReactions:
            [...groups.values()].reduce((count, group) => count + group.items.length, 0) === 1,
        },
      );
      if (this.absorbNudgeSend(result, memberId, { created, skipped })) {
        delivered.add(memberId);
      }
    }

    // Only stamp the people a message actually reached. Somebody with no Slack id on file has not
    // been asked, and must not accumulate an escalation nobody ever told them about.
    this.stampNudgeLedger(
      stamped
        .filter(({ memberId }) => delivered.has(memberId))
        .map(({ item, memberId }) => ({
          domain: item.domain,
          subjectId: item.subjectId,
          memberId,
        })),
      now.toISOString(),
    );
    if (delivered.size > 0) {
      this.recordAudit({
        type: "paper_slots.nudged",
        actor,
        details: { member_ids: [...delivered], item_count: stamped.length },
      });
    }
    return {
      ok: true,
      status: 200,
      payload: { created, skipped, papers_considered: papersConsidered },
    };
  }

  /**
   * Every paper currently waiting on a venue-cycle stage, with who would hear about it.
   *
   * The same computation the stage sweep runs, returned instead of sent -- the same arrangement
   * `collectPaperNudgeBatches` has with `sendPaperSlotNudges`, and for the same reason: a preview
   * that is a different calculation from the send is a preview that lies.
   */
  collectPaperflowStageNudges(nowIso?: string): AdminBotServiceResponse<{
    items: AdminBotPaperflowStageNudge[];
  }> {
    const now = nowIso ? new Date(nowIso) : new Date();
    if (Number.isNaN(now.getTime())) {
      return serviceError(400, "now must be a date");
    }
    return { ok: true, status: 200, payload: { items: this.gatherPaperflowStages(now).items } };
  }

  private gatherPaperflowStages(now: Date): { items: AdminBotPaperflowStageNudge[] } {
    return this.withPaperTables(() => this.sweepPaperflowStages(now));
  }

  private sweepPaperflowStages(now: Date): { items: AdminBotPaperflowStageNudge[] } {
    const ledger = this.nudgeLedgerIndex();
    const roster = this.store.listLabMembers();
    const priorityMemberId = this.options.paperflowPriorityMemberId;
    const items: AdminBotPaperflowStageNudge[] = [];
    const dataset = this.deadlineReadModel(DEADLINE_VENUES);

    for (const paper of this.store.listPapers()) {
      const evidence = this.paperRows().listPaperflowEvidence(paper.id);
      const open = openPaperflowStage({
        paper,
        slots: this.paperRows().listPaperSlots(paper.id),
        evidence,
        now,
        conferenceOver: isPaperConferenceOver(paper, dataset, now),
      });
      if (!open || !paperflowStageAsksAuthor(paper, open.stage)) {
        continue;
      }
      const recipient = paperflowRecipient(paper, roster, priorityMemberId);
      const entry = recipient
        ? ledger.get(`paperflow_stage|${open.subjectId}|${recipient.member.id}`)
        : ledger.get(`paperflow_stage|${open.subjectId}`);
      // The cadence belongs to the paper, not to the rung of the ladder it happens to be on. Each
      // stage carries its own ledger row, so closing one opened the next with a fresh row and no
      // history -- and the author who had just answered got a mail about the same paper the very
      // next morning. Evidence counts as recently-heard-from for the same reason a nudge does:
      // somebody who has just told us where the paper is has earned the same quiet a nudge buys.
      const heardFrom = [
        ...adminBotPaperflowStages.map((stage) => {
          const key = `paperflow_stage|${adminBotPaperflowSubjectId(paper.id, stage)}`;
          return (recipient ? ledger.get(`${key}|${recipient.member.id}`) : ledger.get(key))
            ?.last_nudged_at;
        }),
        ...evidence.map((row) => row.recorded_at),
      ]
        .filter((value): value is string => Boolean(value))
        .map((value) => Date.parse(value))
        .filter((value) => !Number.isNaN(value));
      // -Infinity on a paper nobody has ever been asked about, which is due by definition.
      const lastHeardFrom = Math.max(...heardFrom, Number.NEGATIVE_INFINITY);
      items.push({
        paper_id: paper.id,
        title: paper.title,
        stage: open.stage,
        stage_label: adminBotPaperflowStageRegistry[open.stage].label,
        reason: open.reason,
        deadline_bearing: open.deadlineBearing,
        // A paper with no full member on it is reported rather than dropped. Silently skipping it
        // makes an unowned paper indistinguishable from a paper with nothing outstanding, which is
        // exactly the paper somebody needs to look at.
        ...(recipient
          ? {
              recipient_member_id: recipient.member.id,
              recipient_name: recipient.member.name,
              recipient_author_index: recipient.authorIndex,
              prioritized: recipient.prioritized,
            }
          : { unroutable_reason: "no full member on the author list" }),
        ...(paper.venue ? { venue: paper.venue } : {}),
        ...(entry?.last_nudged_at ? { last_nudged_at: entry.last_nudged_at } : {}),
        nudge_count: entry?.nudge_count ?? 0,
        due:
          (entry?.nudge_count ?? 0) < PAPERFLOW_STAGE_NUDGE_CAP &&
          isNudgeDue(entry, now, PAPERFLOW_STAGE_NUDGE_INTERVAL_MS) &&
          lastHeardFrom <= now.getTime() - PAPERFLOW_STAGE_NUDGE_INTERVAL_MS,
        ...((entry?.nudge_count ?? 0) >= PAPERFLOW_STAGE_NUDGE_CAP ? { exhausted: true } : {}),
      });
    }
    return { items };
  }

  /**
   * Email the author holding each paper's venue cycle about the stage it is waiting on.
   *
   * Email rather than Slack, and separate from `sendPaperSlotNudges`, because the answer is an
   * email: the whole loop is "we ask, the venue writes to you, you bcc us and this stops". A Slack
   * DM asking somebody to bcc a mailbox makes them switch apps to answer, and the reply path is
   * where these die.
   *
   * Composes nothing from caller input and picks nobody -- recipients come from the author list and
   * the text from the registry -- so it runs from cron on the same footing as
   * `sendMandatoryFieldsReminders`.
   */
  async sendPaperflowStageNudges(actor: string): Promise<
    AdminBotServiceResponse<
      AdminBotMemberNudgeResult & {
        papers_considered: number;
        unroutable: string[];
        /** "<paper_id>:<stage>" for every stage that hit the follow-up cap and was not mailed. */
        exhausted: string[];
      }
    >
  > {
    const botEmail = this.options.paperflowBotEmail?.trim();
    if (!botEmail) {
      return serviceError(
        503,
        "paperflow stage nudges need a bot mailbox to name; set ADMINBOT_BOT_EMAIL",
      );
    }
    const now = new Date();
    const { items } = this.gatherPaperflowStages(now);
    const created: AdminBotStoredProposal[] = [];
    const skipped: AdminBotMemberNudgeSkip[] = [];
    const unroutable: string[] = [];
    const exhausted: string[] = [];
    const stamped: Array<{ subjectId: string; memberId: string }> = [];

    for (const item of items) {
      if (!item.recipient_member_id) {
        unroutable.push(item.paper_id);
        continue;
      }
      if (item.exhausted) {
        exhausted.push(`${item.paper_id}:${item.stage}`);
        continue;
      }
      if (!item.due) {
        continue;
      }
      const paper = this.store.getPaper(item.paper_id);
      const member = this.store.getLabMember(item.recipient_member_id);
      if (!paper || !member) {
        continue;
      }
      const entry = this.nudgeLedgerIndex().get(
        `paperflow_stage|${item.paper_id}:${item.stage}|${member.id}`,
      );
      const mail = paperflowStageEmail({
        paper,
        stage: item.stage,
        recipient: {
          member,
          authorIndex: item.recipient_author_index ?? 0,
          prioritized: item.prioritized ?? false,
        },
        botEmail,
        ...(entry ? { entry } : {}),
      });
      // One mail per paper per stage rather than one per person: unlike the slot sweep, two papers
      // at different stages have nothing to say to each other, and a single digest would bury the
      // one bcc instruction that is the entire point of the message.
      const result = await this.sendMemberNudge(
        {
          channel: "email",
          recipient_member_ids: [member.id],
          subject: mail.subject,
          message: mail.body,
        },
        actor,
        // The body counts the follow-ups already sent, so this is one card per paper, stage and
        // follow-up: a send that keeps failing does not stack a new copy on every pass.
        { dedupePortalNotification: true },
      );
      if (this.absorbNudgeSend(result, member.id, { created, skipped })) {
        stamped.push({ subjectId: `${item.paper_id}:${item.stage}`, memberId: member.id });
      }
    }

    // Only people a message actually reached. Somebody with no address on file has not been asked
    // and must not accumulate a count nobody ever told them about -- same rule as the slot sweep.
    this.stampNudgeLedger(
      stamped.map(({ subjectId, memberId }) => ({
        domain: "paperflow_stage" as const,
        subjectId,
        memberId,
      })),
      now.toISOString(),
    );
    if (stamped.length > 0 || unroutable.length > 0 || exhausted.length > 0) {
      this.recordAudit({
        type: "paperflow_stages.nudged",
        actor,
        details: {
          sent: stamped.length,
          unroutable: unroutable.length,
          exhausted: exhausted.length,
        },
      });
    }
    return {
      ok: true,
      status: 200,
      payload: { created, skipped, papers_considered: items.length, unroutable, exhausted },
    };
  }

  /**
   * Close a venue-cycle stage because the mail that proves it happened arrived.
   *
   * This is the other half of the nudge: the ask names a mailbox, and a bcc to that mailbox lands
   * here. Recording it is what stops the chase, so the confidence floor matters -- a false close is
   * silent by construction, because the failure mode is a message that never gets sent.
   *
   * Idempotent on (paper, stage): a second bcc on the same decision is the author forwarding the
   * thread again, not a second decision.
   */
  recordPaperflowEvidence(params: {
    paperId: string;
    stage: string;
    messageId?: string;
    subject?: string;
    sender?: string;
    confidence?: number;
    recordedBy?: AdminBotPaperflowEvidenceRecord["recorded_by"];
    /** Why, in a person's words: "moved to a Springer journal". Shown with the record. */
    note?: string;
    actor: string;
  }): AdminBotServiceResponse<{ recorded: boolean; record: AdminBotPaperflowEvidenceRecord }> {
    if (!isAdminBotPaperflowStage(params.stage)) {
      return serviceError(400, `${params.stage} is not a PaperFlow stage`);
    }
    const paper = this.store.getPaper(params.paperId);
    if (!paper) {
      return serviceError(404, "paper not found");
    }
    const recordedBy = params.recordedBy ?? "email_bcc";
    if (
      recordedBy === "email_bcc" &&
      (params.confidence ?? 0) < adminBotPaperflowEvidenceMinConfidence
    ) {
      return serviceError(
        422,
        `the match was only ${Math.round((params.confidence ?? 0) * 100)}% confident; a human should confirm which paper and stage this closes`,
      );
    }
    const existing = this.store
      .listPaperflowEvidence(params.paperId)
      .find((row) => row.stage === params.stage);
    if (existing) {
      return { ok: true, status: 200, payload: { recorded: false, record: existing } };
    }
    const record: AdminBotPaperflowEvidenceRecord = {
      paper_id: params.paperId,
      stage: params.stage,
      recorded_at: new Date().toISOString(),
      recorded_by: recordedBy,
      ...(params.messageId ? { message_id: params.messageId } : {}),
      ...(params.subject ? { subject: params.subject } : {}),
      ...(params.sender ? { sender: params.sender } : {}),
      ...(typeof params.confidence === "number" ? { confidence: params.confidence } : {}),
      ...(params.note?.trim() ? { note: params.note.trim() } : {}),
    };
    this.store.savePaperflowEvidence(record);
    this.recordAudit({
      type: "paperflow_stage.evidenced",
      actor: params.actor,
      details: { paper_id: params.paperId, stage: params.stage, recorded_by: recordedBy },
    });
    return { ok: true, status: 200, payload: { recorded: true, record } };
  }

  /**
   * The admin review queue plus the only safe PaperFlow targets it may close right now.
   *
   * Candidates come from the same open-stage walk as the reminder sweep. The UI never invents a
   * stage name or offers a paper whose current venue stage is already closed.
   */
  listEmailReviews(): AdminBotServiceResponse<{
    reviews: AdminBotEmailReviewItem[];
    paperflow_candidates: AdminBotEmailReviewPaperflowCandidate[];
    recent_resolutions: AdminBotResolvedEmailReviewItem[];
  }> {
    const reviews = this.store.listEmailReviews();
    // Candidates are only ever offered against a held message, and the walk that finds them visits
    // every open paper. An empty queue -- the usual state -- needs neither the walk nor the list.
    const stageResult = reviews.length
      ? this.collectPaperflowStageNudges()
      : ({ ok: true, status: 200, payload: { items: [] } } as const);
    if (!stageResult.ok) {
      return stageResult;
    }
    const evidenceByMessage = new Map(
      this.store
        .listPaperflowEvidence()
        .filter((record) => record.message_id)
        .map((record) => [record.message_id as string, record]),
    );
    const recentResolutions = this.store.listResolvedEmailReviews(20).map((review) => {
      const evidence = evidenceByMessage.get(review.message_id);
      const paper = evidence ? this.store.getPaper(evidence.paper_id) : undefined;
      const actor = this.store.getLabMember(review.resolved_by);
      return {
        ...review,
        ...(actor ? { resolved_by_name: actor.name } : {}),
        ...(evidence
          ? {
              paper_id: evidence.paper_id,
              ...(paper ? { paper_title: paper.title } : {}),
              stage: evidence.stage,
              stage_label: adminBotPaperflowStageRegistry[evidence.stage].label,
            }
          : {}),
      };
    });
    return {
      ok: true,
      status: 200,
      payload: {
        reviews,
        recent_resolutions: recentResolutions,
        paperflow_candidates: stageResult.payload.items.map((item) => ({
          paper_id: item.paper_id,
          title: item.title,
          stage: item.stage,
          stage_label: adminBotPaperflowStageRegistry[item.stage].label,
          ...(item.venue ? { venue: item.venue } : {}),
        })),
      },
    };
  }

  /**
   * Put every undecided message to the reviewer, once each, as an approval they can answer.
   *
   * The queue this drains used to be reachable only through the Email Review tab, which is a page
   * somebody has to remember to open -- so the handful of messages a pass cannot decide sat in it.
   * Each one becomes an `email_review.resolve` proposal instead, which the approval channel puts in
   * front of the reviewer and which carries the resolution to apply when they say yes.
   *
   * Two resolutions, and which one is proposed is decided here rather than guessed at by the
   * reviewer. A message held because a PaperFlow bcc could not be matched is proposed as evidence
   * when the queue offers exactly one open stage it could belong to -- that is the case where there
   * is nothing to choose between. Everything else is proposed as a dismissal, which is what the
   * queue's `unknown` items actually need: they are messages nobody can attach to anything, and
   * clearing one writes no evidence and closes no stage.
   *
   * Said once per message per touch, through the ledger. The pass runs hourly and sees the same
   * held message every time, so without that a single undecided email would mint a new approval
   * every hour until it was answered.
   */
  proposeEmailReviewResolutions(
    actor: string,
    nowIso = new Date().toISOString(),
  ): AdminBotServiceResponse<{ proposed: string[]; already_asked: string[] }> {
    const queue = this.listEmailReviews();
    if (!queue.ok) {
      return queue;
    }
    const { reviews, paperflow_candidates: candidates } = queue.payload;
    const ledger = this.nudgeLedgerIndex();
    const pending = this.pendingEmailReviewProposals({ remindersOnly: true });
    const proposed: string[] = [];
    const alreadyAsked: string[] = [];
    for (const review of reviews) {
      // A reply to a reminder is proposed the moment it arrives, with the resolution it actually
      // supports. A second, generic dismissal beside it would be two approvals for one email.
      if (pending.has(review.message_id)) {
        alreadyAsked.push(review.message_id);
        continue;
      }
      // The updated stamp is part of the subject so a message the pass re-examines and holds again
      // is asked about again, while one sitting untouched is asked exactly once.
      const subject = `${review.message_id}|${review.updated_at}`;
      if (this.hasNudgeBeenSaid(ledger, "email_review", subject)) {
        alreadyAsked.push(review.message_id);
        continue;
      }
      const only =
        review.category === "paperflow_bcc" && candidates.length === 1 ? candidates[0] : undefined;
      const resolution: AdminBotEmailReviewResolution = only
        ? { kind: "paperflow_evidence", paper_id: only.paper_id, stage: only.stage }
        : { kind: "dismissed" };
      const summary = only
        ? `Resolve held email from ${review.sender}: record as ${only.stage_label} evidence for ${only.title}`
        : `Resolve held email from ${review.sender}: dismiss (${review.reason ?? review.category})`;
      const created = this.createProposal({
        type: "email_review.resolve",
        summary,
        // The message itself, not a person: what an approval on this decides is what happens to
        // this row, and the reviewer is whoever the channel authenticated.
        target: { service: "adminbot", channel: "adminbot", target: review.message_id },
        proposed_payload: {
          message_id: review.message_id,
          thread_id: review.thread_id,
          sender: review.sender,
          ...(review.subject ? { subject: review.subject } : {}),
          ...(review.reason ? { held_because: review.reason } : {}),
          resolution,
        },
        undo_plan:
          resolution.kind === "dismissed"
            ? "Dismissing writes no evidence and closes no stage; the message stays in the mailbox and the audit row names who dismissed it."
            : "Delete the recorded PaperFlow evidence for this stage, which reopens it for the chase.",
      });
      if (!created.ok) {
        return serviceError(created.status, created.error.message);
      }
      this.markNudgeSaid("email_review", subject, actor, nowIso);
      proposed.push(review.message_id);
    }
    return { ok: true, status: 200, payload: { proposed, already_asked: alreadyAsked } };
  }

  /** Settle one held email after an administrator has made the decision automation refused. */
  resolveEmailReview(params: {
    messageId: string;
    resolution: AdminBotEmailReviewResolution;
    actor: string;
    /** `reply` when the member's own answer is applied without a reviewer; see reminder-reply-auto. */
    recordedBy?: "admin" | "reply";
  }): AdminBotServiceResponse<{
    resolution: AdminBotEmailReviewResolution["kind"];
    evidence_recorded: boolean;
  }> {
    const review = this.store.getEmailReview(params.messageId);
    if (!review) {
      return serviceError(404, "email review not found or already resolved");
    }
    const resolution = params.resolution;
    let evidenceRecorded = false;
    if (resolution.kind === "paperflow_evidence") {
      const openStages = this.collectPaperflowStageNudges();
      if (!openStages.ok) {
        return openStages;
      }
      const targetIsOpen = openStages.payload.items.some(
        (item) => item.paper_id === resolution.paper_id && item.stage === resolution.stage,
      );
      if (!targetIsOpen) {
        return serviceError(409, "that paper stage is no longer open for evidence");
      }
      const evidence = this.recordPaperflowEvidence({
        paperId: resolution.paper_id,
        stage: resolution.stage,
        messageId: review.message_id,
        ...(review.subject ? { subject: review.subject } : {}),
        sender: review.sender,
        recordedBy: params.recordedBy ?? "admin",
        ...(resolution.note ? { note: resolution.note } : {}),
        actor: params.actor,
      });
      if (!evidence.ok) {
        return evidence;
      }
      evidenceRecorded = evidence.payload.recorded;
    } else if (resolution.kind !== "dismissed") {
      const applied = this.applyReminderReplyResolution(
        review,
        resolution,
        params.actor,
        params.recordedBy ?? "admin",
      );
      if (!applied.ok) {
        return applied;
      }
      evidenceRecorded = applied.payload.evidence_recorded;
    }
    const resolvedAt = new Date().toISOString();
    if (
      !this.store.resolveEmailReview({
        messageId: review.message_id,
        resolution: resolution.kind,
        resolvedBy: params.actor,
        resolvedAt,
      })
    ) {
      return serviceError(409, "email review was resolved by another administrator");
    }
    this.recordAudit({
      type: "email_review.resolved",
      actor: params.actor,
      details: {
        message_id: review.message_id,
        resolution: resolution.kind,
        ...(resolution.kind === "paperflow_evidence" || resolution.kind === "paperflow_skipped"
          ? { paper_id: resolution.paper_id, stage: resolution.stage }
          : {}),
        ...(resolution.kind === "paperflow_skipped" && resolution.later_stages
          ? { later_stages: true }
          : {}),
        ...(resolution.kind === "paper_slot_waived"
          ? { paper_id: resolution.paper_id, slot: resolution.slot }
          : {}),
        ...(resolution.kind === "rec_letter_submitted"
          ? { request_id: resolution.request_id, schools: resolution.schools }
          : {}),
        ...(resolution.kind === "rec_letter_confirmed"
          ? { request_id: resolution.request_id, member_id: resolution.member_id }
          : {}),
        ...(params.recordedBy === "reply" ? { recorded_by: "reply" } : {}),
        ...(resolution.kind === "reminder_snoozed"
          ? {
              domain: resolution.domain,
              subject_id: resolution.subject_id,
              member_id: resolution.member_id,
              until: resolution.until,
            }
          : {}),
        ...("note" in resolution && resolution.note ? { note: resolution.note } : {}),
      },
    });
    return {
      ok: true,
      status: 200,
      payload: { resolution: resolution.kind, evidence_recorded: evidenceRecorded },
    };
  }

  /** Message ids that already have an `email_review.resolve` waiting on somebody. */
  /**
   * Message ids with an `email_review.resolve` still waiting on an admin. `remindersOnly` keeps it
   * to the ones a reminder reply proposed (they carry the model's reading): the hourly pass still
   * re-asks about its own proposals once it has touched the message again.
   */
  private pendingEmailReviewProposals(options: { remindersOnly?: boolean } = {}): Set<string> {
    const ids = new Set<string>();
    for (const proposal of this.store.listProposalsByType("email_review.resolve")) {
      const payload = proposal.proposed_payload as
        | { message_id?: unknown; reading?: unknown }
        | undefined;
      if (
        proposal.status === "pending" &&
        typeof payload?.message_id === "string" &&
        (!options.remindersOnly || payload.reading !== undefined)
      ) {
        ids.add(payload.message_id);
      }
    }
    return ids;
  }

  /**
   * The AdminBot reminder an inbound email answers, and what that reminder asked about.
   *
   * Undefined when it answers none -- including when it looks like a reply but came from somebody
   * other than the person the reminder went to. The open-stage walk only runs once a reminder has
   * matched, so the inbox pass can ask this of every message.
   */
  matchReminderReply(params: {
    sender: string;
    subject?: string;
    threadId?: string;
    nowIso?: string;
  }): AdminBotReminderReplyMatch | undefined {
    const now = params.nowIso ? new Date(params.nowIso) : new Date();
    if (Number.isNaN(now.getTime())) {
      return undefined;
    }
    const found = matchReminderSend(
      listReminderSends(this.store, now),
      {
        sender: params.sender,
        ...(params.subject ? { subject: params.subject } : {}),
        ...(params.threadId ? { threadId: params.threadId } : {}),
      },
      (memberId) => {
        const member = this.store.getLabMember(memberId);
        return member ? memberAddresses(member) : [];
      },
    );
    if (!found) {
      return undefined;
    }
    const { send, matched_by } = found;
    const targets = this.reminderSendTargets(send, now);
    return {
      reminder_action_id: send.action_id,
      reminder_type: send.type,
      reminder_subject: send.subject,
      reminder_body: send.body,
      reminder_sent_at: send.sent_at,
      member_id: send.member_id,
      member_name: this.store.getLabMember(send.member_id)?.name ?? send.member_id,
      matched_by,
      ...(send.message_id_header ? { reminder_message_id: send.message_id_header } : {}),
      targets,
    };
  }

  /**
   * Read the one-tap answers on AdminBot's Slack nudges and record each one.
   *
   * Every delivered nudge that carried the legend (service.slack-reactions.ts) is read from the
   * member's own DM. Each answer becomes one `slack_reaction.*` proposal keyed on the nudge and the
   * answer, so re-running finds nothing new and an answer is never applied twice. An answer that
   * settles the one thing the nudge asked about runs at once (`apply`); every other answer is kept
   * for an admin (`review`). A dry run reads and reports, and writes nothing.
   */
  async runSlackReactions(params: {
    dryRun: boolean;
    reader: SlackReactionReader;
    nowIso?: string;
    limit?: number;
  }): Promise<
    AdminBotServiceResponse<{
      dry_run: boolean;
      checked: number;
      answers: SlackReactionAnswerRow[];
      read_errors: number;
    }>
  > {
    const now = params.nowIso ? new Date(params.nowIso) : new Date();
    if (Number.isNaN(now.getTime())) {
      return serviceError(400, "nowIso is not a date");
    }
    const nowIso = now.toISOString();
    const limit = Math.max(1, Math.min(params.limit ?? 200, 500));
    const nudges = listSlackReactionNudges(this.store, now).slice(0, limit);
    const answers: SlackReactionAnswerRow[] = [];
    let readErrors = 0;
    for (const nudge of nudges) {
      const member = this.store.getLabMember(nudge.member_id);
      // The record was relinked to another Slack account since the send: that DM is not theirs now.
      if (!member || (member.slack_user_id?.trim() ?? "") !== nudge.slack_user_id) {
        continue;
      }
      let reactions;
      try {
        reactions = await params.reader(nudge.slack_user_id, nudge.slack_ts);
      } catch {
        readErrors += 1;
        continue;
      }
      const answer = readSlackReactionAnswer(reactions, nudge.slack_user_id);
      if (!answer) {
        continue;
      }
      const payload = this.slackReactionPayload(nudge, answer, now, nowIso);
      const mode = payload.resolution ? "apply" : "review";
      const row: SlackReactionAnswerRow = {
        nudge_action_id: nudge.action_id,
        member_id: nudge.member_id,
        reaction: payload.reaction,
        mode,
        label: payload.label,
        ...(payload.why ? { why: payload.why } : {}),
      };
      answers.push(row);
      if (params.dryRun) {
        continue;
      }
      const key = `slack-reaction:${nudge.action_id}:${payload.intent ?? "conflict"}`;
      const emoji = payload.intent ? slackReactionEmoji[payload.intent] : payload.reaction;
      const created = this.createKeyedInternalProposal(
        {
          type: mode === "apply" ? "slack_reaction.apply" : "slack_reaction.review",
          summary:
            mode === "apply"
              ? `${member.name} answered ${emoji} on Slack: ${payload.label}`
              : `${member.name} answered ${emoji} on Slack about ${payload.label}; needs an admin (${payload.why})`,
          target: {
            service: "adminbot",
            channel: "slack",
            target: nudge.slack_user_id,
            recipientMemberId: member.id,
          },
          proposed_payload: payload,
          rationale: "The member reacted to AdminBot's Slack reminder.",
          undo_plan:
            mode === "apply"
              ? "Reopen the stage or slot, or clear the snooze, from the admin page."
              : "Nothing to undo: executing only records that an admin saw it.",
          idempotency_key: key,
        },
        "slack_reaction",
        key,
      );
      if (!created.ok) {
        row.status = "failed";
        row.error = created.error.message;
        continue;
      }
      row.action_id = created.payload.proposal.id;
      if (!created.payload.created) {
        row.status = "already_recorded";
        continue;
      }
      if (mode === "review") {
        row.status = "pending";
        continue;
      }
      const ran = await this.execute(row.action_id, { dry_run: false, idempotency_key: key });
      row.status = ran.ok && ran.payload.status === "executed" ? "executed" : "failed";
      if (row.status === "failed") {
        row.error = ran.ok ? "not executed" : ran.error.message;
      }
    }
    if (!params.dryRun) {
      this.recordAudit({
        type: "slack_reactions.swept",
        actor: "adminbot",
        details: {
          checked: nudges.length,
          new_answers: answers.filter((row) => row.status && row.status !== "already_recorded")
            .length,
          applied: answers.filter((row) => row.status === "executed").length,
          for_review: answers.filter((row) => row.status === "pending").length,
          read_errors: readErrors,
        },
      });
    }
    return {
      ok: true,
      status: 200,
      payload: { dry_run: params.dryRun, checked: nudges.length, answers, read_errors: readErrors },
    };
  }

  private slackReactionPayload(
    nudge: SlackReactionNudge,
    answer: NonNullable<ReturnType<typeof readSlackReactionAnswer>>,
    now: Date,
    nowIso: string,
  ): SlackReactionAnswerPayload {
    const base = {
      nudge_action_id: nudge.action_id,
      member_id: nudge.member_id,
      slack_user_id: nudge.slack_user_id,
      slack_ts: nudge.slack_ts,
      read_at: nowIso,
    };
    const targets = this.reminderSendTargets(nudge, now);
    const label =
      targets
        .filter((target) => target.open)
        .map((target) => target.label)
        .join("; ") ||
      targets.map((target) => target.label).join("; ") ||
      "the reminder";
    if ("conflict" in answer) {
      return {
        ...base,
        reaction: answer.conflict.join(","),
        label,
        why: "the member left two different answers",
      };
    }
    const plan = slackReactionResolution(targets, answer.intent, now);
    return "why" in plan
      ? { ...base, reaction: answer.emoji, intent: answer.intent, label, why: plan.why }
      : {
          ...base,
          reaction: answer.emoji,
          intent: answer.intent,
          label: plan.target.label,
          resolution: plan.resolution,
        };
  }

  private executeSlackReaction(
    proposal: AdminBotStoredProposal,
  ): AdminBotServiceResponse<Record<string, string>> {
    const payload = slackReactionAnswerPayload(proposal.proposed_payload);
    if (!payload) {
      return serviceError(400, "slack reaction payload is invalid");
    }
    const ref = `slack:${payload.slack_ts}`;
    if (proposal.type === "slack_reaction.review") {
      // A person read it. Whatever they decide, they do from the page the label points at.
      return { ok: true, status: 200, payload: { recorded: "seen", slack_message: ref } };
    }
    const nudge = listSlackReactionNudges(this.store, new Date(payload.read_at)).find(
      (row) => row.action_id === payload.nudge_action_id,
    );
    if (
      !nudge ||
      nudge.slack_ts !== payload.slack_ts ||
      nudge.member_id !== payload.member_id ||
      nudge.slack_user_id !== payload.slack_user_id ||
      !payload.intent ||
      !payload.resolution
    ) {
      return serviceError(409, "the reaction no longer matches the nudge it answers");
    }
    // Rebuilt from the live records: if the item closed or changed since the pass read the
    // reaction, the filed write is not what the reaction now supports, and nothing is written.
    const plan = slackReactionResolution(
      this.reminderSendTargets(nudge, new Date(payload.read_at)),
      payload.intent,
      new Date(payload.read_at),
    );
    if ("why" in plan || JSON.stringify(plan.resolution) !== JSON.stringify(payload.resolution)) {
      return serviceError(409, `not applied: ${"why" in plan ? plan.why : "the item changed"}`);
    }
    const resolution = plan.resolution;
    if (resolution.kind === "paperflow_evidence") {
      const evidence = this.recordPaperflowEvidence({
        paperId: resolution.paper_id,
        stage: resolution.stage,
        messageId: ref,
        sender: payload.slack_user_id,
        recordedBy: "reply",
        ...(resolution.note ? { note: resolution.note } : {}),
        actor: payload.member_id,
      });
      return evidence.ok
        ? { ok: true, status: 200, payload: { applied: resolution.kind, slack_message: ref } }
        : evidence;
    }
    const applied = this.applyReminderReplyResolution(
      {
        message_id: ref,
        thread_id: ref,
        sender: payload.slack_user_id,
        category: "slack_reaction",
        reason: `${payload.reaction} on the Slack reminder`,
        updated_at: payload.read_at,
      },
      resolution,
      payload.member_id,
      "reply",
    );
    return applied.ok
      ? { ok: true, status: 200, payload: { applied: resolution.kind, slack_message: ref } }
      : applied;
  }

  /** What one sent reminder asked about, each marked open or settled. */
  private reminderSendTargets(send: ReminderSend, now: Date): AdminBotReminderReplyTarget[] {
    const isConferenceAhead = this.conferenceAheadCheck(now);
    return this.withPaperTables(() =>
      reminderTargets(send, {
        papers: this.store.listPapers(),
        openStages: this.sweepPaperflowStages(now).items,
        openSlots: (paper, memberId) => {
          if (isPaperDormant(paper, now) || isPaperClosed(paper)) {
            return [];
          }
          const stored = this.paperRows().listPaperSlots(paper.id);
          return actionablePaperSlots(
            paper,
            stored,
            now,
            this.paperRows().listSocialDrafts(paper.id),
            { conferenceAhead: isConferenceAhead(paper) },
          )
            .filter(
              (item) =>
                item.slot !== undefined &&
                this.resolvePaperSlotOwner(paper, item.owner).includes(memberId),
            )
            .map((item) => ({ slot: item.slot as string, label: item.label }));
        },
        ledger: this.store.listNudgeLedger(),
        getLogisticsRequest: (requestId) => this.store.getLogisticsRequest(requestId),
      }),
    );
  }

  /**
   * Hold a reply to a reminder for one-click approval. Changes nothing until an admin approves.
   *
   * The reply is filed in the review queue and one `email_review.resolve` proposal carries the
   * resolution the reading supports, plus the nudges to quiet. Nothing is snoozed here: the
   * approval's execution does that, so a rejection leaves the member's reminders as they were.
   * Keyed on the Gmail message id in storage, so the same mail is never proposed twice.
   */
  proposeReminderReply(params: {
    messageId: string;
    threadId: string;
    sender: string;
    subject?: string;
    receivedAt?: string;
    reading: AdminBotReminderReplyReading;
    senderEvidence?: ReminderReplySenderEvidence;
    actor: string;
    nowIso?: string;
  }): AdminBotServiceResponse<{
    proposal_id?: string;
    already_proposed: boolean;
    resolution: AdminBotEmailReviewResolution["kind"];
    snooze_on_approval: string[];
  }> {
    if (!isReminderReplyReading(params.reading)) {
      return serviceError(400, "reminder reply reading is malformed");
    }
    const nowIso = params.nowIso ?? new Date().toISOString();
    const now = new Date(nowIso);
    if (Number.isNaN(now.getTime())) {
      return serviceError(400, "now must be a date");
    }
    const match = this.matchReminderReply({
      sender: params.sender,
      ...(params.subject ? { subject: params.subject } : {}),
      threadId: params.threadId,
      nowIso,
    });
    if (!match) {
      return serviceError(404, "this email does not answer an AdminBot reminder from its sender");
    }
    const { resolution, summary, undo_plan } = reminderReplyResolution(match, params.reading, now);
    const snoozeTargets = match.targets
      .filter((target) => target.open && target.domain !== "rec_letter_reminder")
      .map((target) => ({
        domain: target.domain,
        subject_id: target.subject_id,
        member_id: target.member_id,
      }));
    const snoozeKeys = snoozeTargets.map(
      (target) => `${target.domain}|${target.subject_id}|${target.member_id}`,
    );
    if (this.pendingEmailReviewProposals().has(params.messageId)) {
      return {
        ok: true,
        status: 200,
        payload: { already_proposed: true, resolution: resolution.kind, snooze_on_approval: [] },
      };
    }
    const review: AdminBotEmailReviewItem = {
      message_id: params.messageId,
      thread_id: params.threadId,
      sender: params.sender,
      ...(params.subject ? { subject: params.subject } : {}),
      category: "reminder_reply",
      reason: `reply to "${match.reminder_subject}": ${params.reading.intent}`,
      ...(params.receivedAt ? { received_at: params.receivedAt } : {}),
      updated_at: nowIso,
    };
    const created = this.createKeyedInternalProposal(
      {
        type: "email_review.resolve",
        summary,
        target: { service: "adminbot", channel: "adminbot", target: params.messageId },
        proposed_payload: {
          message_id: params.messageId,
          thread_id: params.threadId,
          sender: params.sender,
          ...(params.subject ? { subject: params.subject } : {}),
          held_because: review.reason,
          reminder_action_id: match.reminder_action_id,
          reading: params.reading,
          resolution,
          snooze_targets: snoozeTargets,
          ...(params.senderEvidence ? { sender_evidence: params.senderEvidence } : {}),
        },
        rationale: `${match.member_name} replied to the reminder "${match.reminder_subject}" (matched by ${match.matched_by}).`,
        undo_plan,
        idempotency_key: `email_review.resolve:${params.messageId}`,
      },
      "email_review",
      `email_review.resolve:${params.messageId}`,
    );
    if (!created.ok) {
      return serviceError(created.status, created.error.message);
    }
    if (!created.payload.created) {
      return {
        ok: true,
        status: 200,
        payload: {
          proposal_id: created.payload.proposal.id,
          already_proposed: true,
          resolution: resolution.kind,
          snooze_on_approval: [],
        },
      };
    }
    this.store.saveEmailReview(review);
    // The hourly pass keys on the same stamp, so it does not ask about this message a second time.
    this.markNudgeSaid(
      "email_review",
      `${review.message_id}|${review.updated_at}`,
      params.actor,
      nowIso,
    );
    this.recordAudit({
      type: "email_review.reminder_reply",
      actor: params.actor,
      action_id: created.payload.proposal.id,
      details: {
        message_id: params.messageId,
        reminder_action_id: match.reminder_action_id,
        member_id: match.member_id,
        intent: params.reading.intent,
        resolution: resolution.kind,
        snooze_on_approval: snoozeKeys.length,
      },
    });
    return {
      ok: true,
      status: 200,
      payload: {
        proposal_id: created.payload.proposal.id,
        already_proposed: false,
        resolution: resolution.kind,
        snooze_on_approval: snoozeKeys,
      },
    };
  }

  /** Quiet the nudges an approved reminder-reply proposal answers. Returns how many it quieted. */
  private snoozeReminderReplyTargets(
    proposal: AdminBotStoredProposal,
    resolution: AdminBotEmailReviewResolution,
  ): number {
    // A dismissal says the reply settles nothing, so the reminders keep running.
    if (resolution.kind === "dismissed") {
      return 0;
    }
    const targets = (proposal.proposed_payload as { snooze_targets?: unknown } | undefined)
      ?.snooze_targets;
    if (!Array.isArray(targets)) {
      return 0;
    }
    const until = new Date(
      Date.now() + reminderReplySnoozeDays * 24 * 60 * 60 * 1000,
    ).toISOString();
    let count = 0;
    for (const raw of targets) {
      const target = raw as { domain?: unknown; subject_id?: unknown; member_id?: unknown };
      if (
        typeof target?.domain !== "string" ||
        typeof target.subject_id !== "string" ||
        typeof target.member_id !== "string"
      ) {
        continue;
      }
      // The resolution already set this one to the member's own date; a 14-day snooze would
      // overwrite it.
      if (
        resolution.kind === "reminder_snoozed" &&
        resolution.domain === target.domain &&
        resolution.subject_id === target.subject_id &&
        resolution.member_id === target.member_id
      ) {
        continue;
      }
      const result = this.snoozeNudge({
        domain: target.domain,
        subjectId: target.subject_id,
        memberId: target.member_id,
        until,
      });
      count += result.ok ? 1 : 0;
    }
    return count;
  }

  /** Why an apply must not run now, re-derived from the store rather than read from the payload. */
  private reminderReplyApplyProblem(proposal: AdminBotStoredProposal): string | undefined {
    const payload = parseApplyPayload(proposal);
    if (!payload) {
      return "reminder reply payload is invalid";
    }
    const member = this.store.getLabMember(payload.member_id);
    const roster = member ? memberAddresses(member).map((address) => address.toLowerCase()) : [];
    const match = this.matchReminderReply({
      sender: payload.review.sender,
      ...(payload.review.subject ? { subject: payload.review.subject } : {}),
      threadId: payload.review.thread_id,
    });
    if (
      !match ||
      match.reminder_action_id !== payload.reminder_action_id ||
      match.member_id !== payload.member_id
    ) {
      return "the reply no longer matches the reminder it was applied for";
    }
    const verdict = safeAutoVerdict({
      match,
      reading: payload.reading,
      evidence: payload.sender_evidence,
      sender: payload.review.sender,
      rosterAddresses: roster,
      now: new Date(payload.review.updated_at),
    });
    if (!verdict.ok) {
      return `not safe to apply without an admin: ${verdict.why}`;
    }
    const resolved = this.store
      .listProposalsByType("email_review.resolve")
      .find(
        (review) =>
          (review.proposed_payload as { message_id?: unknown } | undefined)?.message_id ===
            payload.review.message_id &&
          this.store.getExecutionResult(review.id)?.status === "executed",
      );
    if (resolved) {
      return `an admin already resolved this reply (${resolved.id})`;
    }
    if (JSON.stringify(verdict.resolution) !== JSON.stringify(payload.resolution)) {
      return "the stored resolution is not the one the safe path builds";
    }
    if (
      payload.receipt_to !== bareAddress(payload.review.sender) ||
      !roster.includes(payload.receipt_to)
    ) {
      return "the receipt address is not the member's roster address";
    }
    return undefined;
  }

  /** Why a receipt must not be sent: anything but the fixed text, to the roster address, for an apply. */
  private reminderReplyConfirmProblem(proposal: AdminBotStoredProposal): string | undefined {
    const row = proposal.proposed_payload as Record<string, unknown> | undefined;
    const sourceId = typeof row?.source_action_id === "string" ? row.source_action_id : "";
    const kind = row?.kind === "applied" || row?.kind === "undone" ? row.kind : undefined;
    const apply = sourceId ? this.store.getProposal(sourceId) : undefined;
    const payload = apply ? parseApplyPayload(apply) : undefined;
    const result = sourceId ? this.store.getExecutionResult(sourceId) : undefined;
    if (!kind || !payload || result?.status !== "executed" || result.dry_run) {
      return "a receipt is only sent for a reminder reply that was applied";
    }
    if (kind === "undone" && !undoneBy(this.store, sourceId)) {
      return "an undo receipt is only sent once the reply was undone";
    }
    const member = this.store.getLabMember(payload.member_id);
    const roster = member ? memberAddresses(member).map((address) => address.toLowerCase()) : [];
    const expected = expectedReceipt(payload, kind);
    if (row?.to !== expected.to || !roster.includes(expected.to)) {
      return "a receipt only goes to the member's roster address";
    }
    if (row?.subject !== expected.subject || row?.body !== expected.body) {
      return "a receipt must be the fixed template";
    }
    return undefined;
  }

  /** The writes behind the resolutions a reminder reply can propose. Each checks it still applies. */
  private applyReminderReplyResolution(
    review: AdminBotEmailReviewItem,
    resolution: Exclude<
      AdminBotEmailReviewResolution,
      { kind: "dismissed" | "paperflow_evidence" }
    >,
    actor: string,
    recordedBy: "admin" | "reply",
  ): AdminBotServiceResponse<{ evidence_recorded: boolean }> {
    switch (resolution.kind) {
      case "paperflow_skipped": {
        if (!isAdminBotPaperflowStage(resolution.stage)) {
          return serviceError(400, `${resolution.stage} is not a PaperFlow stage`);
        }
        const openStages = this.collectPaperflowStageNudges();
        if (!openStages.ok) {
          return openStages;
        }
        if (
          !openStages.payload.items.some(
            (item) => item.paper_id === resolution.paper_id && item.stage === resolution.stage,
          )
        ) {
          return serviceError(409, "that paper stage is no longer open");
        }
        // A paper that left this venue's track will not reach its later stages either. Each gets
        // the same admin record, so the chase does not step onto the next one tomorrow.
        const stages = resolution.later_stages
          ? adminBotPaperflowStages.slice(adminBotPaperflowStages.indexOf(resolution.stage))
          : [resolution.stage];
        let recorded = false;
        for (const stage of stages) {
          const evidence = this.recordPaperflowEvidence({
            paperId: resolution.paper_id,
            stage,
            messageId: review.message_id,
            ...(review.subject ? { subject: review.subject } : {}),
            sender: review.sender,
            recordedBy,
            note: `skipped: ${resolution.note}`,
            actor,
          });
          if (!evidence.ok) {
            return evidence;
          }
          recorded ||= evidence.payload.recorded;
        }
        return { ok: true, status: 200, payload: { evidence_recorded: recorded } };
      }
      case "paper_slot_waived": {
        const waived = this.waivePaperSlot({
          paperId: resolution.paper_id,
          slot: resolution.slot,
          reason: resolution.note,
          memberId: actor,
        });
        return waived.ok
          ? { ok: true, status: 200, payload: { evidence_recorded: false } }
          : serviceError(waived.status, waived.error.message);
      }
      case "rec_letter_submitted": {
        const request = this.store.getLogisticsRequest(resolution.request_id);
        if (!request) {
          return serviceError(404, "letter request not found");
        }
        const named = new Set(resolution.schools);
        let changed = false;
        const schools = (request.schools ?? []).map((school) => {
          if (!named.has(school.school) || isLetterStatusSubmitted(school.letter_status)) {
            return school;
          }
          changed = true;
          return { ...school, letter_status: "submitted" };
        });
        if (!changed) {
          return serviceError(409, "those letters are already marked submitted");
        }
        this.store.saveLogisticsRequest({
          ...request,
          schools,
          updated_at: new Date().toISOString(),
        });
        return { ok: true, status: 200, payload: { evidence_recorded: false } };
      }
      case "rec_letter_confirmed": {
        const confirmed = confirmLetterSubmitted(
          this.letterConfirmDeps(),
          resolution.request_id,
          resolution.member_id,
        );
        return confirmed.ok
          ? { ok: true, status: 200, payload: { evidence_recorded: false } }
          : serviceError(confirmed.status, confirmed.error.message);
      }
      case "paper_venue_decision": {
        const paper = this.store.getPaper(resolution.paper_id);
        if (!paper) {
          return serviceError(404, "paper not found");
        }
        // Only onto an undecided paper. A recorded verdict came from the website, OpenReview or an
        // earlier reply, and a stray "rejected" on an old thread must not overwrite any of them.
        if ((paper.venue_decision ?? "pending") !== "pending") {
          return serviceError(409, `the paper is already recorded as ${paper.venue_decision}`);
        }
        // The same gate the author's own card applies: an acceptance needs the Overleaf link filed.
        if (
          resolution.decision === "accept" &&
          !isAdminBotPaperAcceptanceUnblocked(this.store.listPaperSlots(paper.id))
        ) {
          return serviceError(409, adminBotPaperAcceptanceNeedsOverleafReason);
        }
        const saved = this.upsertPaper(
          { ...paper, venue_decision: resolution.decision },
          { actor },
        );
        if (!saved.ok) {
          return saved;
        }
        const evidence = this.recordPaperflowEvidence({
          paperId: paper.id,
          stage: "decision",
          messageId: review.message_id,
          ...(review.subject ? { subject: review.subject } : {}),
          sender: review.sender,
          recordedBy,
          note: `${resolution.decision === "accept" ? "accepted" : "rejected"}: ${resolution.note}`,
          actor,
        });
        if (!evidence.ok) {
          return evidence;
        }
        return {
          ok: true,
          status: 200,
          payload: { evidence_recorded: evidence.payload.recorded },
        };
      }
      case "reminder_snoozed": {
        const snoozed = this.snoozeNudge({
          domain: resolution.domain,
          subjectId: resolution.subject_id,
          memberId: resolution.member_id,
          until: resolution.until,
        });
        return snoozed.ok
          ? { ok: true, status: 200, payload: { evidence_recorded: false } }
          : serviceError(snoozed.status, snoozed.error.message);
      }
    }
  }

  private reminderReplyAutoDeps(): ReminderReplyAutoDeps {
    return {
      store: this.store,
      createKeyedProposal: (proposal, key) =>
        this.createKeyedInternalProposal(proposal, "reminder_reply", key),
      execute: (actionId, request) => this.execute(actionId, request),
      resolveEmailReview: (params) => this.resolveEmailReview(params),
      undoLetterConfirmation: (requestId, memberId) =>
        undoLetterConfirmation(this.letterConfirmDeps(), requestId, memberId),
      recordAudit: (event) => this.recordAudit(event),
    };
  }

  /**
   * What one reminder reply would do, without doing it: apply and confirm, or hold for review.
   *
   * The dry run and the backfill both read this, so what they print is what the live path does.
   * Only safeAutoVerdict decides "apply"; the model's reading can send a reply to review but can
   * never widen what an apply writes.
   */
  planReminderReply(params: {
    sender: string;
    threadId: string;
    subject?: string;
    reading: AdminBotReminderReplyReading;
    senderEvidence?: ReminderReplySenderEvidence;
    nowIso?: string;
  }): AdminBotServiceResponse<{
    mode: "apply" | "review";
    member_id: string;
    member_name: string;
    resolution: AdminBotEmailReviewResolution;
    summary: string;
    label?: string;
    receipt?: { to: string; subject: string; body: string };
    why_review?: string;
  }> {
    if (!isReminderReplyReading(params.reading)) {
      return serviceError(400, "reminder reply reading is malformed");
    }
    const nowIso = params.nowIso ?? new Date().toISOString();
    const match = this.matchReminderReply({
      sender: params.sender,
      ...(params.subject ? { subject: params.subject } : {}),
      threadId: params.threadId,
      nowIso,
    });
    if (!match) {
      return serviceError(404, "this email does not answer an AdminBot reminder from its sender");
    }
    const member = this.store.getLabMember(match.member_id);
    const verdict = safeAutoVerdict({
      match,
      reading: params.reading,
      evidence: params.senderEvidence,
      sender: params.sender,
      rosterAddresses: member ? memberAddresses(member) : [],
      now: new Date(nowIso),
    });
    if (!verdict.ok) {
      const { resolution, summary } = reminderReplyResolution(
        match,
        params.reading,
        new Date(nowIso),
      );
      return {
        ok: true,
        status: 200,
        payload: {
          mode: "review",
          member_id: match.member_id,
          member_name: match.member_name,
          resolution,
          summary,
          why_review: verdict.why,
        },
      };
    }
    const label = verdict.target.label;
    return {
      ok: true,
      status: 200,
      payload: {
        mode: "apply",
        member_id: match.member_id,
        member_name: match.member_name,
        resolution: verdict.resolution,
        summary: `${applySummaryVerb(verdict.resolution)}: ${label} (${match.member_name} replied to the reminder)`,
        label,
        receipt: {
          to: bareAddress(params.sender),
          subject: reminderReplyReceiptSubject(match.reminder_subject),
          body: reminderReplyConfirmationBody({
            memberName: match.member_name,
            label,
            resolution: verdict.resolution,
          }),
        },
      },
    };
  }

  /**
   * A reminder reply: applied only when it passes the safe-auto rule, held for an admin otherwise.
   *
   * The safe path marks one PaperFlow stage done, as the member, and mails the fixed receipt to
   * their roster address. Everything else -- and an apply that fails its own checks -- goes through
   * `proposeReminderReply`, which changes nothing until approved. A successful apply withdraws any
   * proposal still waiting on the same message, so a stale approval cannot write it a second time.
   */
  async autoApplyReminderReply(params: {
    messageId: string;
    threadId: string;
    sender: string;
    subject?: string;
    receivedAt?: string;
    reading: AdminBotReminderReplyReading;
    senderEvidence?: ReminderReplySenderEvidence;
    actor: string;
    /** The bot mailbox the receipt goes from. */
    account?: string;
    nowIso?: string;
  }): Promise<
    AdminBotServiceResponse<
      | ({ mode: "applied" } & ReminderReplyAutoOutcome & { superseded: string[] })
      | { mode: "duplicate"; apply_action_id?: string }
      | {
          mode: "proposed";
          proposal_id?: string;
          already_proposed: boolean;
          resolution: AdminBotEmailReviewResolution["kind"];
          apply_error?: string;
        }
    >
  > {
    // A reply already applied (by another pass, or a backfill) is settled: never re-file it. An
    // apply that was filed but never executed (the pass stopped in between) is not settled; it
    // falls through and is run, or goes to an admin.
    const applied = this.store.listProposalsByType("reminder_reply.apply").find((proposal) => {
      const ran = this.store.getExecutionResult(proposal.id);
      return (
        proposal.target?.target === params.messageId && ran?.status === "executed" && !ran.dry_run
      );
    });
    if (applied) {
      return { ok: true, status: 200, payload: { mode: "duplicate", apply_action_id: applied.id } };
    }
    // One clock for the plan and the apply: the execute-time re-check rebuilds the resolution from
    // the review's updated_at, so a snooze planned a millisecond earlier would not match it.
    const nowIso = params.nowIso ?? new Date().toISOString();
    const plan = this.planReminderReply({ ...params, nowIso });
    if (!plan.ok) {
      return plan;
    }
    let applyError: string | undefined;
    const match =
      plan.payload.mode === "apply"
        ? this.matchReminderReply({
            sender: params.sender,
            ...(params.subject ? { subject: params.subject } : {}),
            threadId: params.threadId,
            nowIso,
          })
        : undefined;
    if (
      plan.payload.mode === "apply" &&
      match &&
      params.senderEvidence &&
      plan.payload.resolution.kind !== "dismissed" &&
      plan.payload.receipt
    ) {
      const outcome = await autoApplyReminderReply(this.reminderReplyAutoDeps(), {
        review: {
          message_id: params.messageId,
          thread_id: params.threadId,
          sender: params.sender,
          ...(params.subject ? { subject: params.subject } : {}),
          category: "reminder_reply",
          reason: `reply to "${match.reminder_subject}": ${params.reading.decision ?? params.reading.intent}`,
          ...(params.receivedAt ? { received_at: params.receivedAt } : {}),
          updated_at: nowIso,
        },
        match,
        reading: params.reading,
        resolution: plan.payload.resolution,
        evidence: params.senderEvidence,
        summary: plan.payload.summary,
        label: plan.payload.label ?? "this stage",
        receiptTo: plan.payload.receipt.to,
        ...(params.account ? { account: params.account } : {}),
      });
      if (outcome.outcome === "duplicate") {
        return {
          ok: true,
          status: 200,
          payload: {
            mode: "duplicate",
            ...(outcome.apply_action_id ? { apply_action_id: outcome.apply_action_id } : {}),
          },
        };
      }
      if (outcome.outcome === "applied") {
        // The apply's execute withdraws the pending review proposals in the same write; this second
        // sweep only catches one filed after that write.
        const withdrawn = outcome.apply_action_id
          ? String(
              this.store.getExecutionResult(outcome.apply_action_id)?.artifacts?.superseded ?? "",
            )
          : "";
        const superseded = [
          ...new Set([
            ...withdrawn.split(",").filter(Boolean),
            ...this.withdrawReviewProposals(params.messageId, params.actor),
          ]),
        ];
        return { ok: true, status: 200, payload: { mode: "applied", ...outcome, superseded } };
      }
      applyError = outcome.error;
    }
    const proposed = this.proposeReminderReply(params);
    if (!proposed.ok) {
      return proposed;
    }
    return {
      ok: true,
      status: 200,
      payload: {
        mode: "proposed",
        ...(proposed.payload.proposal_id ? { proposal_id: proposed.payload.proposal_id } : {}),
        already_proposed: proposed.payload.already_proposed,
        resolution: proposed.payload.resolution,
        ...(applyError ? { apply_error: applyError } : {}),
      },
    };
  }

  /** The executed, not undone, apply that settled this reply, if any. */
  private liveReminderReplyApply(messageId: string): string | undefined {
    return this.store
      .listProposalsByType("reminder_reply.apply")
      .find(
        (apply) =>
          apply.target?.target === messageId &&
          this.store.getExecutionResult(apply.id)?.status === "executed" &&
          !undoneBy(this.store, apply.id),
      )?.id;
  }

  /** Reject every review proposal still waiting on this message; an apply has settled it. */
  /**
   * Test seam: runs inside the apply's transaction, after the stage write and the withdrawals. A
   * throw here stands in for a crash between them and must leave neither behind.
   */
  afterReminderReplyStageWrite?: () => void;

  /**
   * Run `fn` as one store transaction where the store has them (SQLite), rolling back when it
   * returns a failure or throws. The memory store is synchronous and single-process, so a plain
   * call is already atomic there.
   */
  private inStoreTransaction<T extends { ok: boolean }>(fn: () => T): T {
    if (!this.store.runInTransaction) {
      return fn();
    }
    let failed: T | undefined;
    try {
      return this.store.runInTransaction<T>(() => {
        const result = fn();
        if (!result.ok) {
          failed = result;
          throw new Error("adminbot: store transaction rolled back");
        }
        return result;
      });
    } catch (error) {
      if (failed) {
        return failed;
      }
      throw error;
    }
  }

  private withdrawReviewProposals(messageId: string, actor: string): string[] {
    const withdrawn: string[] = [];
    for (const proposal of this.store.listProposalsByType("email_review.resolve")) {
      const payload = proposal.proposed_payload as { message_id?: unknown } | undefined;
      if (
        payload?.message_id !== messageId ||
        (proposal.status !== "pending" && proposal.status !== "approved") ||
        this.store.getExecutionResult(proposal.id)?.status === "executed"
      ) {
        continue;
      }
      const removed = this.removePending(proposal.id, {
        actor,
        note: "superseded by reminder_reply.apply",
      });
      if (removed.ok) {
        withdrawn.push(proposal.id);
      }
    }
    return withdrawn;
  }

  /** Take back one applied reply, for the member it was applied for. Only reached from their mail. */
  private async undoReminderReply(
    applyActionId: string,
    requestedBy: string,
  ): Promise<AdminBotServiceResponse<{ undo_action_id: string; reverted: string }>> {
    const key = `reminder_reply.undo:${applyActionId}`;
    const created = this.createKeyedInternalProposal(
      {
        type: "reminder_reply.undo",
        summary: `Undo reminder reply ${applyActionId}`,
        target: { service: "adminbot", channel: "adminbot", target: applyActionId },
        proposed_payload: { apply_action_id: applyActionId, requested_by: requestedBy },
        undo_plan: "Resolve the reply again from the review queue.",
        idempotency_key: key,
      },
      "reminder_reply",
      key,
    );
    if (!created.ok) {
      return serviceError(created.status, created.error.message);
    }
    const undoId = created.payload.proposal.id;
    const executed = await this.execute(undoId, { dry_run: false, idempotency_key: key });
    if (!executed.ok) {
      return serviceError(executed.status, executed.error.message);
    }
    return {
      ok: true,
      status: 200,
      payload: { undo_action_id: undoId, reverted: executed.payload.artifacts?.reverted ?? "" },
    };
  }

  /**
   * Accepted papers whose conference has been held (or whose venue moved on), so their conference
   * stage and attendance roll-call are no longer asked about. Read-only; for the backfill report.
   */
  conferencesClosedByVenue(nowIso?: string): Array<{
    paper_id: string;
    title: string;
    venue?: string;
    unanswered_attendance: number;
  }> {
    const now = nowIso ? new Date(nowIso) : new Date();
    const dataset = this.deadlineReadModel(DEADLINE_VENUES);
    const rows: Array<{
      paper_id: string;
      title: string;
      venue?: string;
      unanswered_attendance: number;
    }> = [];
    for (const paper of this.store.listPapers()) {
      if (isPaperClosed(paper) || !isConferenceBranchOpen(paper)) {
        continue;
      }
      if (!isPaperConferenceOver(paper, dataset, now)) {
        continue;
      }
      if (this.store.listPaperflowEvidence(paper.id).some((row) => row.stage === "conference")) {
        continue;
      }
      const venue = paper.accepted_venue ?? paper.venue;
      rows.push({
        paper_id: paper.id,
        title: paper.title,
        ...(venue ? { venue } : {}),
        unanswered_attendance: mergeConferenceAttendance(
          paper,
          this.paperRows().listConferenceAttendees(paper.id),
        ).filter((row) => row.attending === "unknown").length,
      });
    }
    return rows;
  }

  /** The applied reply an "undo" from this sender on this thread would take back, if any. Read-only. */
  findUndoableReminderReply(params: {
    threadId: string;
    sender: string;
  }): ReturnType<typeof findUndoableApply> {
    return findUndoableApply(this.store, {
      threadId: params.threadId,
      sender: params.sender,
      addressesOf: (memberId) => {
        const member = this.store.getLabMember(memberId);
        return member ? memberAddresses(member).map((address) => address.toLowerCase()) : [];
      },
    });
  }

  /**
   * A member's "undo" on the thread of a receipt: revert the newest applied reply there that was
   * applied for them, and tell them it is back. 403 unless the mail is authenticated from their own
   * roster address; 404 when there is nothing of theirs to undo.
   */
  async undoReminderReplyFromEmail(params: {
    threadId: string;
    sender: string;
    messageId: string;
    senderEvidence?: ReminderReplySenderEvidence;
    account?: string;
  }): Promise<
    AdminBotServiceResponse<{
      undo_action_id: string;
      apply_action_id: string;
      confirm_action_id?: string;
      confirm_error?: string;
    }>
  > {
    const evidence = parseSenderEvidence(params.senderEvidence);
    const sender = bareAddress(params.sender);
    if (
      !evidence?.authenticated ||
      evidence.from !== sender ||
      (evidence.reply_to && evidence.reply_to !== sender) ||
      evidence.forwarded
    ) {
      return serviceError(403, "an undo must come authenticated from the member's own address");
    }
    const found = this.findUndoableReminderReply(params);
    if (!found) {
      return serviceError(404, "no applied reminder reply of this sender's on this thread");
    }
    const undone = await this.undoReminderReply(found.proposal.id, found.payload.member_id);
    if (!undone.ok) {
      return undone;
    }
    const note = await sendReminderReplyNote(this.reminderReplyAutoDeps(), {
      sourceActionId: found.proposal.id,
      kind: "undone",
      ...expectedReceipt(found.payload, "undone"),
      summary: `Tell ${found.payload.member_name} their reply was undone`,
      ...(params.account ? { account: params.account } : {}),
      key: `reminder_reply.confirm:${params.messageId}`,
    });
    return {
      ok: true,
      status: 200,
      payload: {
        undo_action_id: undone.payload.undo_action_id,
        apply_action_id: found.proposal.id,
        ...note,
      },
    };
  }

  /**
   * The ledger, for tests and for the admin sweep view.
   *
   * Exposed rather than reached for through the store, so a caller cannot accidentally write it:
   * the only thing that stamps a nudge is the sweep itself.
   */
  listNudgeLedgerForTest(domain?: string): AdminBotNudgeLedgerRecord[] {
    return this.store.listNudgeLedger(domain);
  }

  /**
   * What the lab has already said about workshops, per conference.
   *
   * Two answers from one read, because the sweep needs both and they mean different things.
   * `passed` is the set of conferences whose pass has run at all -- checked first, so a second
   * pass is never started for a conference already done, whatever it found. `messaged` is who
   * actually received a message for each, checked per recipient immediately before sending, so a
   * pass that died halfway and is retried by hand cannot text the people it already reached.
   *
   * Reading rather than deciding: the window is the schedule's business, this is only the record.
   */
  workshopNudgeHistory(): {
    passed: Set<string>;
    messaged: Map<string, Set<string>>;
  } {
    const passed = new Set<string>();
    const messaged = new Map<string, Set<string>>();
    for (const entry of this.store.listNudgeLedger("workshop_nudge")) {
      if (!entry.last_nudged_at) {
        continue;
      }
      if (entry.member_id === ADMINBOT_WORKSHOP_NUDGE_PASS_MARKER) {
        passed.add(entry.subject_id);
        continue;
      }
      const people = messaged.get(entry.subject_id) ?? new Set<string>();
      people.add(entry.member_id);
      messaged.set(entry.subject_id, people);
      // A member row is also proof the pass ran, for a conference stamped before the marker
      // existed. Cheaper than a migration and exactly as correct.
      passed.add(entry.subject_id);
    }
    return { passed, messaged };
  }

  /**
   * Record that the workshop pass for one conference has happened.
   *
   * The marker is written whether or not anybody was messaged -- that is what it is for. Members
   * are stamped one at a time by the sweep as each send succeeds rather than in a batch at the
   * end, because a crash between the send and the stamp is exactly the case that produces a double
   * text, and the smaller that window is the better.
   */
  recordWorkshopNudgeSent(params: {
    conferenceKey: string;
    memberId?: string;
    nowIso?: string;
  }): void {
    const nowIso = params.nowIso ?? new Date().toISOString();
    this.store.saveNudgeLedgerEntry({
      domain: "workshop_nudge",
      subject_id: params.conferenceKey,
      member_id: params.memberId ?? ADMINBOT_WORKSHOP_NUDGE_PASS_MARKER,
      last_nudged_at: nowIso,
      nudge_count: 1,
    });
  }

  /** Push one thing off for a while. The author's own call, and bounded by the service. */
  snoozeNudge(params: {
    domain: string;
    subjectId: string;
    memberId: string;
    until: string;
  }): AdminBotServiceResponse<{ snoozed_until: string }> {
    if (!(adminBotNudgeDomains as readonly string[]).includes(params.domain)) {
      return serviceError(400, "unknown nudge domain");
    }
    const bounded = boundSnooze(params.until, new Date());
    if (!bounded.ok) {
      return serviceError(400, bounded.error);
    }
    const existing = this.store
      .listNudgeLedger(params.domain)
      .find(
        (entry) => entry.subject_id === params.subjectId && entry.member_id === params.memberId,
      );
    this.store.saveNudgeLedgerEntry({
      domain: params.domain as AdminBotNudgeDomain,
      subject_id: params.subjectId,
      member_id: params.memberId,
      nudge_count: existing?.nudge_count ?? 0,
      ...(existing?.last_nudged_at ? { last_nudged_at: existing.last_nudged_at } : {}),
      snoozed_until: bounded.until,
    });
    return { ok: true, status: 200, payload: { snoozed_until: bounded.until } };
  }

  /**
   * Turn the artifacts already on the roster's papers into slot rows.
   *
   * Runs once, by hand, at the point evidence tracking is switched on -- and idempotently, so
   * running it twice is safe. Without it the first sweep asks the author of every published paper
   * in the lab for a brainstorm doc, which is how a lab learns to ignore AdminBot.
   */
  backfillPaperSlots(
    actor: string,
    options: { dryRun?: boolean; quietDays?: number } = {},
  ): AdminBotServiceResponse<{
    papers_scanned: number;
    papers_changed: number;
    slots_written: number;
    venues_filled: number;
    papers_settled: number;
    dry_run: boolean;
  }> {
    const now = new Date();
    let changed = 0;
    let slotsWritten = 0;
    let venuesFilled = 0;
    let settled = 0;
    const papers = this.store.listPapers();
    for (const paper of papers) {
      const plan = planPaperBackfill({
        paper,
        existing: this.store.listPaperSlots(paper.id),
        now,
        ...(options.quietDays === undefined ? {} : { quietDays: options.quietDays }),
      });
      if (plan.settled) {
        settled += 1;
      }
      if (plan.slots.length === 0 && !plan.venue) {
        continue;
      }
      changed += 1;
      slotsWritten += plan.slots.length;
      if (plan.venue) {
        venuesFilled += 1;
      }
      if (options.dryRun) {
        continue;
      }
      for (const slot of plan.slots) {
        this.store.savePaperSlot(slot);
      }
      if (plan.venue) {
        this.store.savePaper({ ...paper, venue: plan.venue, updated_at: now.toISOString() });
      }
    }
    if (!options.dryRun && changed > 0) {
      this.recordAudit({
        type: "paper_slots.backfilled",
        actor,
        details: { papers: changed, slots: slotsWritten, venues: venuesFilled },
      });
    }
    return {
      ok: true,
      status: 200,
      payload: {
        papers_scanned: papers.length,
        papers_changed: changed,
        slots_written: slotsWritten,
        venues_filled: venuesFilled,
        papers_settled: settled,
        dry_run: Boolean(options.dryRun),
      },
    };
  }

  /** Set only while an all-paper sweep runs; see withRosterSnapshot. */
  private rosterSnapshot: AdminBotLabMember[] | undefined;
  /** The snapshot's name index, built once per snapshot rather than once per paper. */
  private rosterByName: Map<string, AdminBotLabMember> | undefined;
  /** Set only while a read-only all-paper sweep runs; see withPaperTables. */
  private paperTables: PaperTableSnapshot | undefined;

  /** Per-paper rows: from the sweep's one-read-per-table snapshot when one is running. */
  private paperRows(): PaperRowReader {
    return this.paperTables ?? this.store;
  }

  /** Runs a synchronous, read-only sweep against one read of each per-paper table. */
  private withPaperTables<T>(sweep: () => T): T {
    if (this.paperTables) {
      return sweep();
    }
    this.paperTables = new PaperTableSnapshot(this.store);
    try {
      return sweep();
    } finally {
      this.paperTables = undefined;
    }
  }

  /**
   * Runs a synchronous, read-only sweep with one roster read shared by every per-paper owner
   * lookup. A roster read parses every member's whole payload, so reading it per paper made the
   * admin sweeps cost seconds and stall the synchronous store for everyone else meanwhile.
   */
  private withRosterSnapshot<T>(sweep: () => T): T {
    if (this.rosterSnapshot) {
      return sweep();
    }
    this.rosterSnapshot = this.store.listLabMembers();
    try {
      return sweep();
    } finally {
      this.rosterSnapshot = undefined;
      this.rosterByName = undefined;
    }
  }

  /**
   * Who a slot's owner role resolves to on this paper.
   *
   * `first_author` prefers the explicit field, falls back to whoever filed the paper, and only
   * then tries to match the first free-text author name against the roster -- names are how the
   * paper spells them, so a match is a convenience, never an identity.
   */
  private resolvePaperSlotOwner(
    paper: AdminBotPaperRecord,
    owner: AdminBotPaperSlotOwner,
  ): string[] {
    const roster = this.rosterSnapshot ?? this.store.listLabMembers();
    const byName =
      (this.rosterSnapshot && this.rosterByName) ||
      new Map(roster.map((member) => [member.name.trim().toLocaleLowerCase(), member]));
    this.rosterByName = this.rosterSnapshot ? byName : undefined;
    // The recorded links first, name matching only for the papers that have none. External
    // coauthors carry no roster id, so they fall out of every one of these lists by construction
    // -- which is the whole point of recording them as emails rather than as half-members.
    const linked = authorMemberIds(paper.author_links ?? []);
    const firstAuthor =
      paper.first_author_member_id ??
      paper.submitted_by_member_id ??
      linked[0] ??
      byName.get((paper.authors[0] ?? "").trim().toLocaleLowerCase())?.id;
    switch (owner) {
      case "first_author":
        return firstAuthor ? [firstAuthor] : [];
      case "coauthors":
        return (
          linked.length > 0
            ? linked
            : paper.authors
                .map((name) => byName.get(name.trim().toLocaleLowerCase())?.id)
                .filter((id): id is string => Boolean(id))
        ).filter((id) => id !== firstAuthor);
      case "pi": {
        const head =
          paper.reminder?.head_professor_member_id ??
          this.resolveSettings().head_professor_member_id;
        return head ? [head] : [];
      }
      case "admin":
        return roster
          .filter((member) => adminBotIsAdminOrAbove(member.privilege_level))
          .map((member) => member.id);
    }
  }

  /**
   * Append an observation of where a member is, when it says something new.
   *
   * Every source funnels through here — the login geolocation, a profile edit, an admin — so the
   * "only record a change" rule is enforced in one place rather than at three call sites that
   * would drift apart.
   */
  /**
   * Append one row per changed field. No-ops on an empty list, which is the common case: most
   * saves are a form being re-submitted unchanged, and a log that recorded those would say a
   * member had been active on a day they only looked.
   */
  private recordUpdateEvents(params: {
    subject: AdminBotUpdateSubject;
    slotIds: readonly string[];
    memberId: string;
    source: AdminBotUpdateSource;
    at: string;
    subjectMemberId?: string;
  }): void {
    for (const slotId of params.slotIds) {
      this.store.appendUpdateEvent({
        id: randomUUID(),
        subject: params.subject,
        slot_id: slotId,
        member_id: params.memberId,
        at: params.at,
        source: params.source,
        // Absent on a self-edit, so "did they do it themselves" stays a null check.
        ...(params.subjectMemberId && params.subjectMemberId !== params.memberId
          ? { subject_member_id: params.subjectMemberId }
          : {}),
      });
    }
  }

  /**
   * The newest workshop-matching pass, or undefined before the first one.
   *
   * Plain pass-throughs: the pass is orchestrated in the route because it outlives the request,
   * and the service's job here is only to own the storage.
   */
  latestWorkshopMatchRun(): AdminBotWorkshopMatchRun | undefined {
    return this.store.latestWorkshopMatchRun();
  }

  saveWorkshopMatchRun(run: AdminBotWorkshopMatchRun): void {
    this.store.saveWorkshopMatchRun(run);
  }

  /**
   * Record that somebody opened a tab.
   *
   * Takes the actor rather than looking one up: the caller knows whether an admin is viewing as
   * somebody, and this must never file that browsing under the member being viewed (see
   * contracts/tab-visits.ts).
   *
   * An unknown member is refused, for the same reason the roster refuses one anywhere else: a log
   * that accepts any id is a log whose member column cannot be joined, and the purge sweep would
   * leave those rows behind forever. A blank or over-long tab id is refused rather than trimmed --
   * the UI sends a constant, so a bad one is a bug worth seeing, not a row worth keeping.
   */
  recordTabVisit(
    memberId: string,
    visit: { tab: string; at?: string; impersonated?: boolean },
  ): AdminBotServiceResponse<{ recorded: true }> {
    if (!this.store.getLabMember(memberId)) {
      return serviceError(404, "member not found");
    }
    const tab = visit.tab.trim();
    if (!tab || tab.length > ADMINBOT_TAB_ID_MAX_LENGTH) {
      return serviceError(400, "tab is required");
    }
    this.store.appendTabVisit({
      id: `tabv_${randomUUID()}`,
      member_id: memberId,
      tab,
      // The server's clock, never the browser's: a laptop with a wrong clock would otherwise place
      // its visits outside every window and drag dwell gaps negative.
      at: visit.at ?? new Date().toISOString(),
      ...(visit.impersonated ? { impersonated: true } : {}),
    });
    return { ok: true, status: 200, payload: { recorded: true } };
  }

  /**
   * How often each tab was opened over a window, and by how many people.
   *
   * Derived on read rather than kept as counters: a counter answers "how many" and nothing else,
   * while the rows answer the questions that come after it -- who, in what order, how long -- and
   * those are the ones a write-up needs. The window is days back from now because that is how the
   * question is asked ("last month"), and it is returned in the payload so a reader can say what
   * they measured.
   */
  tabVisitReport(options?: { days?: number }): AdminBotServiceResponse<AdminBotTabVisitReport> {
    const days = clampReportDays(options?.days);
    const to = new Date();
    const from = new Date(to.getTime() - days * 24 * 60 * 60 * 1000);
    const visits = this.store.listTabVisitsSince(from.toISOString());
    return {
      ok: true,
      status: 200,
      payload: summarizeTabVisits(visits, {
        from: from.toISOString(),
        to: to.toISOString(),
        days,
      }),
    };
  }

  /**
   * The rows themselves, for an analysis this service should not be in the business of doing.
   *
   * The report above answers the question the page asks; a paper asks different ones -- transition
   * matrices, per-person sequences, time of day -- and every one of them wants the raw log rather
   * than another endpoint. So this hands over the window and stops.
   */
  listTabVisits(options?: {
    days?: number;
  }): AdminBotServiceResponse<{ visits: AdminBotTabVisit[]; from: string; days: number }> {
    const days = clampReportDays(options?.days);
    const from = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
    return {
      ok: true,
      status: 200,
      payload: { visits: this.store.listTabVisitsSince(from), from, days },
    };
  }

  /** Every sign-in this member has made, newest first. */
  listLoginEvents(
    memberId: string,
    limit?: number,
  ): AdminBotServiceResponse<{ logins: AdminBotLoginEvent[] }> {
    if (!this.store.getLabMember(memberId)) {
      return serviceError(404, "member not found");
    }
    return {
      ok: true,
      status: 200,
      payload: { logins: this.store.listLoginEvents(memberId, limit) },
    };
  }

  /**
   * One member's sign-in log read as a travel timeline.
   *
   * The whole log, not a page of it: the point of the page this feeds is the shape of a year, and
   * a limit would silently truncate the timeline into a lie about when somebody got home. The
   * collapse to stays is what keeps the payload small -- a year of daily logins is a few dozen
   * stays -- so the row count the reader sees is bounded by how much they actually travelled.
   *
   * The derivation is deliberately server-side and shared: the same stays back the timeline, the
   * trip list and the CSV, and three readers each collapsing the log their own way is three
   * answers to "how long was she in Singapore".
   */
  buildMemberTravelHistory(
    memberId: string,
    range?: { fromIso?: string; toIso?: string },
  ): AdminBotServiceResponse<{ travel: AdminBotTravelHistory }> {
    const member = this.store.getLabMember(memberId);
    if (!member) {
      return serviceError(404, "member not found");
    }
    const from = range?.fromIso?.trim();
    const to = range?.toIso?.trim();
    // Filtered before the collapse, not after: a stay is a run of consecutive sign-ins, and
    // dropping rows from the middle of one would split a single stay into two and report a
    // departure and a return that never happened.
    const events = this.store
      .listLoginEvents(memberId)
      .filter((event) => (!from || event.at >= from) && (!to || event.at <= to));
    return {
      ok: true,
      status: 200,
      payload: {
        travel: buildTravelHistory(events, {
          memberId,
          ...(member.name ? { memberName: member.name } : {}),
        }),
      },
    };
  }

  /** Everything this member has changed, newest first. */
  listUpdateEventsByMember(
    memberId: string,
    limit?: number,
  ): AdminBotServiceResponse<{ updates: AdminBotUpdateEvent[] }> {
    if (!this.store.getLabMember(memberId)) {
      return serviceError(404, "member not found");
    }
    return {
      ok: true,
      status: 200,
      payload: { updates: this.store.listUpdateEventsByMember(memberId, limit) },
    };
  }

  /**
   * The last N edits anyone made, newest first, with the names filled in.
   *
   * The lab-wide read this table never had. `listUpdateEventsByMember` answers "what has this
   * person touched" and `...BySlot` answers "who has touched this field"; neither answers the
   * question an admin actually asks, which is "what has been changed lately, and by whom".
   *
   * Capped rather than paged: this is a feed somebody scans, and a page-two nobody clicks is more
   * machinery than the question needs.
   */
  listRecentUpdates(limit = 50): AdminBotServiceResponse<{ updates: AdminBotRecentUpdate[] }> {
    return this.enrichUpdates((capped) => this.store.listRecentUpdateEvents(capped), limit);
  }

  /**
   * Everything done to one member's record, whoever did it.
   *
   * The per-object read the lab-wide feed was a poor substitute for: on a profile the question is
   * "who has been in my record", and answering it from a page of everybody's edits means scrolling
   * past the lab. The store's two-clause query is where the self-edit case is explained.
   */
  listRecentUpdatesForMember(
    memberId: string,
    limit = 20,
  ): AdminBotServiceResponse<{ updates: AdminBotRecentUpdate[] }> {
    if (!this.store.getLabMember(memberId)) {
      return serviceError(404, "member not found");
    }
    return this.enrichUpdates(
      (capped) => this.store.listUpdateEventsForMemberRecord(memberId, capped),
      limit,
    );
  }

  /**
   * Everything done to one paper: the record itself and every evidence slot on it.
   *
   * Gated the way the paper's own checklist is -- an author reads their paper, an admin reads any
   * -- because the history names the same slots the checklist does, and a read nobody checked
   * would be a way around a rule the surface beside it enforces.
   */
  listRecentUpdatesForPaper(
    paperId: string,
    viewer: { memberId?: string; isAdmin: boolean },
    limit = 20,
  ): AdminBotServiceResponse<{ updates: AdminBotRecentUpdate[] }> {
    const paper = this.store.getPaper(paperId);
    if (!paper) {
      return serviceError(404, "paper not found");
    }
    if (!viewer.isAdmin) {
      const member = viewer.memberId ? this.store.getLabMember(viewer.memberId) : undefined;
      if (!member || !this.memberOwnsPaper(member, paper)) {
        return serviceError(403, "members can only read papers they authored");
      }
    }
    return this.enrichUpdates(
      (capped) => this.store.listUpdateEventsForPaper(paperId, capped),
      limit,
    );
  }

  /**
   * Stored events with the names filled in.
   *
   * One implementation for all three reads: the ids on a row are the same ids whichever question
   * asked for it, and a second copy of this join is how one of them would start rendering a member
   * id where the others render a name.
   */
  private enrichUpdates(
    read: (limit: number) => AdminBotUpdateEvent[],
    limit: number,
  ): AdminBotServiceResponse<{ updates: AdminBotRecentUpdate[] }> {
    const capped = Math.min(Math.max(Math.trunc(limit) || 0, 1), 200);
    // Names for the two ids on each row, resolved once for the whole page rather than per row.
    const names = new Map(this.store.listLabMembers().map((member) => [member.id, member.name]));
    // Titles from the papers snapshot kept per papers-table version: a fresh listPapers() parsed
    // every paper's whole payload (about a megabyte) on each feed read just to name a few of them.
    const titles = this.readModels.get(
      "paper-titles",
      this.store.rowVersion?.(["adminbot_papers"]),
      () => new Map(this.allPapersSnapshot().map((paper) => [paper.id, paper.title])),
    );
    const updates = read(capped).map((event) => {
      const parsed = parseSlotId(event.slot_id);
      const actorName = names.get(event.member_id);
      const subjectName = event.subject_member_id ? names.get(event.subject_member_id) : undefined;
      const paperTitle = parsed?.paperId ? titles.get(parsed.paperId) : undefined;
      return {
        id: event.id,
        at: event.at,
        subject: event.subject,
        source: event.source,
        actor_member_id: event.member_id,
        slot_id: event.slot_id,
        ...(actorName ? { actor_name: actorName } : {}),
        ...(event.subject_member_id ? { subject_member_id: event.subject_member_id } : {}),
        ...(subjectName ? { subject_member_name: subjectName } : {}),
        ...(parsed?.paperId ? { paper_id: parsed.paperId } : {}),
        ...(paperTitle ? { paper_title: paperTitle } : {}),
        ...(parsed?.field ? { field_key: parsed.field } : {}),
      } satisfies AdminBotRecentUpdate;
    });
    return { ok: true, status: 200, payload: { updates } };
  }

  /** Everyone who has ever changed this one slot, newest first. */
  listUpdateEventsBySlot(
    slotId: string,
    limit?: number,
  ): AdminBotServiceResponse<{ updates: AdminBotUpdateEvent[] }> {
    return {
      ok: true,
      status: 200,
      payload: { updates: this.store.listUpdateEventsBySlot(slotId, limit) },
    };
  }

  recordMemberLocation(params: {
    memberId: string;
    source: AdminBotLocationSource;
    raw: string;
    timezone?: string;
    /** The zone to stamp the collection time in local wall-clock; see `observationFor`'s note. */
    zone?: string;
  }): AdminBotServiceResponse<{ recorded: boolean; entry?: AdminBotMemberLocationEntry }> {
    const entry = observationFor({
      memberId: params.memberId,
      source: params.source,
      raw: params.raw,
      observedAt: new Date().toISOString(),
      ...(params.timezone ? { timezone: params.timezone } : {}),
      ...(params.zone ? { zone: params.zone } : {}),
    });
    if (!entry) {
      return { ok: true, status: 200, payload: { recorded: false } };
    }
    const latest = latestBySource(this.store.listMemberLocations(params.memberId, 50)).get(
      params.source,
    );
    if (!isNewObservation(latest, entry)) {
      return { ok: true, status: 200, payload: { recorded: false } };
    }
    this.store.appendMemberLocation(entry);
    this.recordAudit({
      type: "member.location_observed",
      actor: params.memberId,
      details: { source: entry.source, country: entry.country, place: entry.place_label },
    });
    return { ok: true, status: 200, payload: { recorded: true, entry } };
  }

  listMemberLocations(
    memberId: string,
    limit?: number,
  ): AdminBotServiceResponse<{ locations: AdminBotMemberLocationEntry[] }> {
    if (!this.store.getLabMember(memberId)) {
      return serviceError(404, `unknown member ${memberId}`);
    }
    return {
      ok: true,
      status: 200,
      payload: { locations: this.store.listMemberLocations(memberId, limit) },
    };
  }

  /** The question to put to one member, if there is one. Drives the banner on their own profile. */
  memberLocationDrift(
    memberId: string,
  ): AdminBotServiceResponse<{ drift: AdminBotLocationDrift | null }> {
    const member = this.store.getLabMember(memberId);
    if (!member) {
      return serviceError(404, `unknown member ${memberId}`);
    }
    const drift = detectLocationDrift(
      member,
      this.store.listMemberLocations(memberId, 50),
      new Date(),
    );
    return { ok: true, status: 200, payload: { drift: drift ?? null } };
  }

  /**
   * Everyone the lab should re-check before scheduling something. Admin surface.
   *
   * One query over the recent window rather than one per member: the roster is ~160 people and
   * this is rendered on a tab, not a cron.
   */
  listLocationDrifts(): AdminBotServiceResponse<{ drifts: AdminBotLocationDrift[] }> {
    // Rebuilt only when a location or a member row changes, or the window moves on a day: this
    // parsed every reading of the last 90 days on each tab load. The window start is in the key
    // by day, which is as fine as the drift rule itself (it counts days, not hours).
    const day = Math.floor(Date.now() / 86_400_000);
    const locations = this.store.rowVersion?.(["adminbot_member_locations"]);
    const members = this.store.rowVersion?.(["adminbot_lab_members"]);
    const drifts = this.readModels.get(
      "location-drifts",
      locations === undefined || members === undefined
        ? undefined
        : `${locations}|${members}|${day}`,
      () => {
        // The sign-ins by member, kept apart from the member join: member rows change many times a
        // day (a daily "seen" stamp each), the readings at most once per member per day.
        const byMember = this.readModels.get(
          "location-drift-sign-ins",
          locations === undefined ? undefined : `${locations}|${day}`,
          () => {
            const since = new Date(day * 86_400_000 - LOCATION_DRIFT_WINDOW_MS).toISOString();
            const grouped = new Map<string, AdminBotMemberLocationEntry[]>();
            // detectLocationDrift reads only sign-in readings, so only those are parsed.
            for (const entry of this.store.listMemberLocationsSince(since, "login_ip")) {
              const held = grouped.get(entry.member_id);
              if (held) {
                held.push(entry);
              } else {
                grouped.set(entry.member_id, [entry]);
              }
            }
            return grouped;
          },
        );
        const now = new Date();
        const found: AdminBotLocationDrift[] = [];
        for (const [memberId, entries] of byMember) {
          const member = this.store.getLabMember(memberId);
          const drift = member ? detectLocationDrift(member, entries, now) : undefined;
          if (drift) {
            found.push(drift);
          }
        }
        return found;
      },
    );
    return { ok: true, status: 200, payload: { drifts } };
  }

  /**
   * The member's answer to "you seem to have moved".
   *
   * Both answers are answers. A confirmation writes the location the member typed through the same
   * self-edit whitelist as any profile field — so it stays self-reported, and the observation it
   * produces is recorded as such. A dismissal writes no location at all and only stamps that the
   * question was asked and settled for that country.
   */
  answerLocationPrompt(
    memberId: string,
    answer: { current_city?: string; timezone?: string },
  ): AdminBotServiceResponse<AdminBotLabMember> {
    const existing = this.store.getLabMember(memberId);
    if (!existing) {
      return serviceError(404, "member not found");
    }
    const drift = detectLocationDrift(
      existing,
      this.store.listMemberLocations(memberId, 50),
      new Date(),
    );
    const city = answer.current_city?.trim();
    if (city) {
      const updated = this.updateOwnProfile(memberId, {
        current_city: city,
        ...(answer.timezone?.trim() ? { timezone: answer.timezone.trim() } : {}),
      });
      if (!updated.ok) {
        return updated;
      }
    }
    // Re-read: updateOwnProfile above wrote a new record, and stamping the answer onto the stale
    // copy would undo it.
    const current = this.store.getLabMember(memberId);
    if (!current) {
      return serviceError(404, "member not found");
    }
    const now = new Date().toISOString();
    const stamped: AdminBotLabMember = {
      ...current,
      location_prompt_answered_at: now,
      ...(drift?.observed_country
        ? { location_prompt_answered_country: drift.observed_country }
        : {}),
      updated_at: now,
    };
    this.store.saveLabMember(stamped);
    this.recordAudit({
      type: "member.location_prompt_answered",
      actor: memberId,
      details: { moved: Boolean(city), asked_about: drift?.observed_country },
    });
    return { ok: true, status: 200, payload: stamped };
  }

  /**
   * The drift question for one member ("you seem to have moved"). There is no check-in question
   * any more: where members are comes only from automatic sources (the live IP, Slack, and a
   * device reading the member chose to share), so nothing here ever asks.
   */
  memberLocationPrompt(memberId: string): AdminBotServiceResponse<{
    drift: AdminBotLocationDrift | null;
  }> {
    const drift = this.memberLocationDrift(memberId);
    if (!drift.ok) {
      return drift;
    }
    return { ok: true, status: 200, payload: { drift: drift.payload.drift } };
  }

  /**
   * File a meeting, or fold an update into one already filed.
   *
   * Sparse by design: the hourly pass sends the notice first and the transcript and attendance
   * whenever they turn up, so this is called several times per meeting with a different subset
   * each time. mergeMeeting is what keeps the earlier fields.
   */
  upsertMeeting(input: AdminBotMeetingRecordInput): AdminBotServiceResponse<AdminBotMeetingRecord> {
    const existing = input.id?.trim() ? this.store.getMeeting(input.id) : undefined;
    // An artifact update repeats the stored start time. Preserve historical nonstandard values
    // until an explicit data repair, rather than moving old recordings during an unrelated update.
    const unchangedHistoricalDate =
      existing !== undefined && input.started_at === existing.started_at;
    const validation = validateMeeting(input, unchangedHistoricalDate, existing);
    if (validation) {
      return serviceError(400, validation);
    }
    const startedAt = unchangedHistoricalDate
      ? input.started_at
      : normalizedMeetingStartedAt(input.started_at)!;
    // Check-ins made through the series' link while people were joining ride along with every
    // write, so a record filed after the meeting picks up who checked in before it existed.
    const stored = this.meetingCheckins().foldIntoRecord(
      mergeMeeting(existing, { ...input, started_at: startedAt }, new Date().toISOString()),
    );
    this.store.saveMeeting(stored);
    this.recordAudit({
      type: existing ? "meeting.updated" : "meeting.recorded",
      actor: input.source,
      details: {
        meeting_id: stored.id,
        started_at: stored.started_at,
        has_summary: Boolean(stored.summary),
        attendee_count: stored.attendees?.length ?? 0,
      },
    });
    return { ok: true, status: 200, payload: stored };
  }

  /**
   * Every meeting with its full roster. Callers must have checked for admin first.
   *
   * `includeShort` exists for the artifact cron, not for the UI: a transcript dropped for a short
   * meeting still has to find its record, and a matcher that cannot see the record would leave the
   * file unattached forever — including the very file that would have proved the meeting was long
   * enough to list after all.
   */
  listMeetings(options?: {
    includeShort?: boolean;
  }): AdminBotServiceResponse<{ meetings: AdminBotMeetingRecord[] }> {
    return {
      ok: true,
      status: 200,
      payload: { meetings: this.listedMeetings(options?.includeShort ?? false) },
    };
  }

  /**
   * One meeting from the list: the whole roster when `memberId` is omitted (the admin view), that
   * member's own line and a headcount when it is given. A meeting the list hides (under the
   * duration floor) is a 404 here too, so this read never reaches what the list would not show.
   */
  getListedMeeting(
    meetingId: string,
    memberId?: string,
  ): AdminBotServiceResponse<AdminBotMeetingRecord> {
    if (memberId !== undefined && !this.store.getLabMember(memberId)) {
      return serviceError(404, `unknown member ${memberId}`);
    }
    const meeting = this.store.getMeeting(meetingId);
    if (
      !meeting ||
      !meetsDurationFloor(meeting, this.resolveSettings().meeting_minimum_minutes ?? 0)
    ) {
      return serviceError(404, `unknown meeting ${meetingId}`);
    }
    return {
      ok: true,
      status: 200,
      payload: memberId === undefined ? meeting : redactMeetingForMember(meeting, memberId),
    };
  }

  /**
   * The Meetings tab's index: one row per recurring meeting, the lab's weekly meeting first and the
   * rest newest first.
   *
   * Every listed meeting is counted, not a page of them, so a series' row says how many recordings
   * its dropdown holds before anyone opens it. Built from heads, never rosters, and the same for
   * every viewer: a title and a count name nobody. A member the store does not know is a 404, as
   * on the list itself.
   */
  listMeetingSeries(memberId?: string): AdminBotServiceResponse<{
    series: AdminBotMeetingSeries[];
  }> {
    if (memberId !== undefined && !this.store.getLabMember(memberId)) {
      return serviceError(404, `unknown member ${memberId}`);
    }
    return {
      ok: true,
      status: 200,
      payload: {
        series: summarizeMeetingSeries(
          this.store.listMeetingHeads(),
          this.resolveSettings().meeting_minimum_minutes ?? 0,
          resolveGroupMeetingTopic(),
        ),
      },
    };
  }

  /**
   * A bounded archive read for the UI; the unpaged methods above still serve existing callers.
   * `seriesKey` narrows it to one recurring meeting's recordings, for that series' dropdown.
   */
  listMeetingsPage(options: {
    limit: number;
    before?: AdminBotMeetingCursor;
    seriesKey?: string;
  }): AdminBotServiceResponse<{
    meetings: AdminBotMeetingRecord[];
    next_cursor?: AdminBotMeetingCursor;
  }> {
    return { ok: true, status: 200, payload: this.listedMeetingsPage(options) };
  }

  listMeetingsPageForMember(
    memberId: string,
    options: { limit: number; before?: AdminBotMeetingCursor; seriesKey?: string },
  ): AdminBotServiceResponse<{
    meetings: AdminBotMeetingRecord[];
    next_cursor?: AdminBotMeetingCursor;
  }> {
    if (!this.store.getLabMember(memberId)) {
      return serviceError(404, `unknown member ${memberId}`);
    }
    const page = this.listedMeetingsPage(options);
    return {
      ok: true,
      status: 200,
      payload: {
        ...page,
        meetings: page.meetings.map((meeting) => redactMeetingForMember(meeting, memberId)),
      },
    };
  }

  private listedMeetingsPage(options: {
    limit: number;
    before?: AdminBotMeetingCursor;
    seriesKey?: string;
  }) {
    const eligible = this.store.listMeetingsPage({
      limit: options.limit + 1,
      ...(options.before ? { before: options.before } : {}),
      ...(options.seriesKey !== undefined ? { seriesKey: options.seriesKey } : {}),
      minimumMinutes: this.resolveSettings().meeting_minimum_minutes ?? 0,
    });
    const meetings = eligible.slice(0, options.limit);
    const last = meetings.at(-1);
    return {
      meetings,
      ...(eligible.length > options.limit && last
        ? { next_cursor: { started_at: last.started_at, id: last.id } }
        : {}),
    };
  }

  /**
   * Correct the roster by hand.
   *
   * Every line written here is stamped `manual`, which is what makes it survive the next import:
   * the person who was there but never unmuted has to stay ticked when the transcript pass runs
   * again. Callers must have checked for admin first.
   */
  setMeetingAttendance(
    meetingId: string,
    attendees: readonly AdminBotMeetingAttendee[],
    actor: string,
  ): AdminBotServiceResponse<AdminBotMeetingRecord> {
    const existing = this.store.getMeeting(meetingId);
    if (!existing) {
      return serviceError(404, `unknown meeting ${meetingId}`);
    }
    const corrected = attendees.map((attendee) => ({ ...attendee, source: "manual" as const }));
    const stored: AdminBotMeetingRecord = {
      ...existing,
      attendees: mergeAttendance(existing.attendees ?? [], corrected),
      updated_at: new Date().toISOString(),
    };
    this.store.saveMeeting(stored);
    this.recordAudit({
      type: "meeting.attendance_updated",
      actor,
      details: { meeting_id: meetingId, changed: corrected.length },
    });
    return { ok: true, status: 200, payload: stored };
  }

  private listedMeetings(includeShort: boolean): AdminBotMeetingRecord[] {
    const floor = this.resolveSettings().meeting_minimum_minutes ?? 0;
    return this.store
      .listMeetings()
      .filter((meeting) => includeShort || meetsDurationFloor(meeting, floor))
      .toSorted(byMostRecent);
  }

  deleteMeeting(
    meetingId: string,
    actor: string,
  ): AdminBotServiceResponse<{ deleted: true; meeting_id: string }> {
    if (!this.store.deleteMeeting(meetingId)) {
      return serviceError(404, `unknown meeting ${meetingId}`);
    }
    this.recordAudit({
      type: "meeting.deleted",
      actor,
      details: { meeting_id: meetingId },
    });
    return { ok: true, status: 200, payload: { deleted: true, meeting_id: meetingId } };
  }

  /**
   * Who has missed the last two group meetings, without telling anybody yet.
   *
   * Separate from the send for the same reason every other sweep here is: an admin gets to read
   * the list before the lab does. It is also what the Meeting Recordings tab renders, so the
   * preview and the message are computed once and cannot disagree.
   *
   * `inviteEmails` is passed in rather than fetched: reading the calendar means shelling out to
   * gog, which is the API layer's job and can fail. When it does, the audience falls back to the
   * roster's own full members and `invite_resolved` says so, so a failed calendar read narrows the
   * nudge rather than stopping it.
   */
  collectMeetingAttendanceNudges(
    params: { inviteEmails?: readonly string[]; nowIso?: string } = {},
  ): AdminBotServiceResponse<{
    streak: number;
    meeting_label: string;
    /** The meetings the streak was measured over, newest first. Fewer than `streak` means nobody can qualify yet. */
    meetings: Array<{ id: string; topic: string; started_at: string }>;
    absent: AdminBotMeetingAbsence[];
    invite_resolved: boolean;
    audience_size: number;
  }> {
    const inviteEmails = params.inviteEmails ?? [];
    const members = this.store.listLabMembers();
    // Attendance records cover every Zoom series. Only the configured weekly group meeting can
    // establish a streak for the group-meeting nudge; a newer topic meeting says nothing about it.
    const groupSeries = meetingSeriesKey(resolveGroupMeetingTopic());
    const records = this.listedMeetings(false).filter(
      (meeting) => meetingSeriesKey(meeting.topic) === groupSeries,
    );
    const meetings = groupMeetingOccurrences(records, this.groupMeetingSchedule());
    const counted = streakMeetings(meetings, adminBotMeetingAbsenceStreak);
    const now = params.nowIso ? new Date(params.nowIso) : new Date();
    const latestAgeMs = counted.length
      ? now.getTime() - Date.parse(counted[0]!.started_at)
      : Number.POSITIVE_INFINITY;
    const fresh =
      latestAgeMs >= 0 && latestAgeMs <= adminBotMeetingNudgeMaxAgeDays * 24 * 60 * 60 * 1000;
    const eligibleMeetings = fresh ? meetings : [];
    const eligibleCounted = fresh ? counted : [];
    return {
      ok: true,
      status: 200,
      payload: {
        streak: adminBotMeetingAbsenceStreak,
        meeting_label: this.groupMeetingLabel(),
        meetings: eligibleCounted.map((meeting) => ({
          id: meeting.representative_id,
          topic: meeting.topic,
          started_at: meeting.started_at,
        })),
        absent: consecutiveAbsences({ meetings: eligibleMeetings, members, inviteEmails }),
        invite_resolved: inviteEmails.length > 0,
        audience_size: meetingAudience(members, inviteEmails).length,
      },
    };
  }

  /**
   * Tell everyone who has missed the last two, on every channel at once.
   *
   * Three deliveries per person and they are not interchangeable. The Slack DM is the one that
   * reaches somebody who is not looking at the Control UI. The stored notification is what the
   * dashboard card and the top-right popup both read, so the message survives the DM scrolling
   * away and reaches a member who never linked Slack at all. And the audit row is what stops the
   * lab saying it twice: the ledger is keyed on the *pair of meetings*, so an hourly cron, a retry
   * and an admin pressing the button collapse into one message, while the next meeting makes a new
   * pair and so a third absence in a row is worth saying something about again.
   *
   * A Slack failure is not a failure of the send. Somebody with no linked Slack account still gets
   * the notification, and reporting that as "skipped" would hide the fact that they were told.
   */
  async sendMeetingAttendanceNudges(
    actor: string,
    params: { inviteEmails?: readonly string[]; nowIso?: string } = {},
  ): Promise<
    AdminBotServiceResponse<{
      notified: string[];
      /** Already told about this same pair of meetings, so left alone. */
      already_told: string[];
      slack_skipped: AdminBotMemberNudgeSkip[];
      invite_resolved: boolean;
    }>
  > {
    const collected = this.collectMeetingAttendanceNudges(params);
    if (!collected.ok) {
      return collected;
    }
    const { absent, meeting_label: meetingLabel } = collected.payload;
    const notified: string[] = [];
    const alreadyTold: string[] = [];
    const slackSkipped: AdminBotMemberNudgeSkip[] = [];
    for (const row of absent) {
      const streakKey = absenceStreakKey(row.missed_meeting_ids);
      if (this.meetingAttendanceAskedFor(streakKey).has(row.member_id)) {
        alreadyTold.push(row.member_id);
        continue;
      }
      const message = buildMeetingAttendanceMessage({
        missedTopics: row.missed_topics,
        meetingLabel,
      });
      // The notification is filed by sendMemberNudge itself, which is what every nudge in the
      // service now does; this call only says what to put on it.
      const sent = await this.sendMemberNudge(
        {
          channel: "slack",
          recipient_member_ids: [row.member_id],
          message,
          kind: "meeting_attendance",
          title: `Please join the next ${meetingLabel}`,
          tab: "adminbotMeetings",
        },
        actor,
      );
      if (!sent.ok) {
        slackSkipped.push({ member_id: row.member_id, reason: sent.error.message });
      } else {
        slackSkipped.push(...sent.payload.skipped);
      }
      // Told only if the portal notification was actually filed. sendMemberNudge files none for
      // somebody it refuses outright (alumni, off the nudge list), and counting them here is how a
      // summary comes to say "told" about people nothing reached.
      if (sent.ok && sent.payload.portal_notified?.includes(row.member_id)) {
        notified.push(row.member_id);
      }
      this.recordAudit({
        type: "meeting_attendance.nudged",
        actor,
        details: { streak: streakKey, member_ids: [row.member_id] },
      });
    }
    return {
      ok: true,
      status: 200,
      payload: {
        notified,
        already_told: alreadyTold,
        slack_skipped: slackSkipped,
        invite_resolved: collected.payload.invite_resolved,
      },
    };
  }

  /** Everyone already told about this exact pair of meetings. */
  private meetingAttendanceAskedFor(streakKey: string): Set<string> {
    const asked = new Set<string>();
    for (const event of this.store.listAuditEvents()) {
      if (event.type !== "meeting_attendance.nudged") {
        continue;
      }
      const details = event.details as { streak?: unknown; member_ids?: unknown } | undefined;
      if (details?.streak !== streakKey || !Array.isArray(details.member_ids)) {
        continue;
      }
      for (const id of details.member_ids) {
        if (typeof id === "string") {
          asked.add(id);
        }
      }
    }
    return asked;
  }

  /** "Monday meeting", from the configured schedule, so the message names the real day. */
  private groupMeetingLabel(): string {
    const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
    const { weekday } = this.groupMeetingSchedule();
    return `${weekdays[weekday] ?? "group"} meeting`;
  }

  /**
   * One member's own notifications, newest first.
   *
   * Scoped by the caller's session, never by a body field: a notification is something the lab
   * said to one person, and the route hands this the member id it authenticated.
   */
  listMemberNotifications(
    memberId: string,
  ): AdminBotServiceResponse<{ notifications: AdminBotMemberNotification[] }> {
    const member = this.store.getLabMember(memberId);
    if (!member) {
      return serviceError(404, `unknown member ${memberId}`);
    }
    // A complete member may already have had a durable warning before this reconciliation shipped.
    // Clear it on the first read as well as on the last profile save, so deployment heals existing
    // rows without asking everybody at 100% to edit and save an arbitrary field again.
    this.clearResolvedProfileNotifications(member);
    this.resolveSettledNotifications(member.id);
    return {
      ok: true,
      status: 200,
      payload: { notifications: this.store.listMemberNotifications(memberId) },
    };
  }

  /**
   * Take a nudge off the dashboard once what it asked for is done or no longer applies.
   *
   * Every notification used to stay until the end of time, so the dashboard filled with things
   * that had long stopped being true: a workshop list whose deadlines were two months gone, last
   * week's "write your weekly line", a job failure that recovered days ago. Each kind is settled by
   * the cheapest check that can tell. Automation alerts are settled by the hourly health pass,
   * which already has the live issue list (see raiseAutomationHealthAlerts). Nothing is deleted:
   * the row is stamped resolved and read, so the popup stops and the escalation queue drains.
   */
  private resolveSettledNotifications(memberId: string, now = new Date()): void {
    const nowIso = now.toISOString();
    let owesWeeklyLine: Map<string, boolean> | undefined;
    for (const notification of this.store.listMemberNotifications(memberId)) {
      if (notification.resolved_at || notification.kind === "automation") {
        continue;
      }
      const ageMs = now.getTime() - Date.parse(notification.created_at);
      let settled: boolean;
      if (notification.title === WEEKLY_UPDATE_NUDGE_TITLE) {
        // Settled when every line it asked for is written, or once the week it asked about is over
        // and the next Sunday sweep has had its turn to ask afresh.
        const weekStart = adminBotWeekStart(new Date(notification.created_at));
        owesWeeklyLine ??= new Map();
        let owes = owesWeeklyLine.get(weekStart);
        if (owes === undefined) {
          const gaps = this.collectWeeklyUpdateGaps(notification.created_at);
          owes = !gaps.ok || gaps.payload.gaps.some((gap) => gap.member_id === memberId);
          owesWeeklyLine.set(weekStart, owes);
        }
        settled = !owes || ageMs > WEEKLY_UPDATE_NUDGE_SHELF_LIFE_MS;
      } else {
        // An escalated nudge is the head professor's to close, not the clock's.
        const shelfLife =
          notification.title === EVIDENCE_NUDGE_TITLE
            ? EVIDENCE_NUDGE_SHELF_LIFE_MS
            : NOTIFICATION_SHELF_LIFE_MS[notification.kind];
        settled = !notification.escalated_at && shelfLife !== undefined && ageMs > shelfLife;
      }
      if (settled) {
        this.store.saveMemberNotification({
          ...notification,
          read_at: notification.read_at ?? nowIso,
          resolved_at: nowIso,
        });
      }
    }
  }

  private clearResolvedProfileNotifications(member: AdminBotLabMember): void {
    if (missingMandatoryProfileFields(member).length > 0) {
      return;
    }
    for (const notification of this.store.listMemberNotifications(member.id)) {
      if (
        notification.kind === "profile" &&
        RESOLVED_PROFILE_NOTIFICATION_TITLES.has(notification.title)
      ) {
        this.store.deleteMemberNotification(notification.id);
      }
    }
  }

  /**
   * The escalation queue: every nudge that went unanswered long enough to be raised, and still is.
   *
   * escalateStaleNudges has been stamping `escalated_at` and sending one group DM per member since
   * it was written, and nothing ever read those stamps back. So the pass computed exactly this list
   * every weekday, said it once in Slack, and kept no record anybody could work through -- miss the
   * message and the day's escalations were invisible.
   *
   * Grouped by member rather than listed flat, because that is the unit of the professor's actual
   * next move: she writes to a person about everything they are sitting on, which is the same
   * reason the escalation itself sends one DM per member however many items are overdue.
   *
   * Drains on its own. An entry is outstanding while it is escalated and unread, so a member
   * acknowledging the nudge takes them off this list through the path they already use -- there is
   * no second "handled" flag here to forget to set.
   *
   * Only full members and major coauthors are listed. The professor only chases the people she
   * works with directly; everyone else's escalations stay stored, unread and drainable, but are
   * not hers to follow up, so they are left off rather than crowding the list.
   */
  listEscalatedNudges(): AdminBotServiceResponse<{
    members: Array<{
      member_id: string;
      name: string;
      slack_user_id?: string;
      /** Oldest escalation for this member, which is what the list is ordered by. */
      escalated_at: string;
      notifications: AdminBotMemberNotification[];
    }>;
  }> {
    const byMember = new Map<string, AdminBotMemberNotification[]>();
    for (const notification of this.store.listEscalatedMemberNotifications()) {
      const existing = byMember.get(notification.member_id);
      if (existing) {
        existing.push(notification);
      } else {
        byMember.set(notification.member_id, [notification]);
      }
    }
    const members = [...byMember.entries()]
      .flatMap(([memberId, notifications]) => {
        const member = this.store.getLabMember(memberId);
        // A notification whose member is gone from the roster is not somebody to chase. It is left
        // in place rather than deleted -- this is a read.
        //
        // "Has left" through `adminBotIsAlumniMember`, which reads `member_type` as well as
        // `status`. A `status`-only test -- which this was -- misses 22 of the lab's 24 alumni:
        // the roster was imported from a spreadsheet that spells it in the type, and those 22
        // carry no status at all. They are also the people least likely to ever answer a nudge, so
        // their escalations never drain, which put departed members permanently at the top of the
        // one queue on My Desk that asks the professor to go and chase somebody in person.
        //
        // `adminBotIsDirectCollaborator` asks that and then narrows to full members and major
        // coauthors (see the doc comment above). Everyone else's escalations are left as they are;
        // nothing here deletes or re-stamps a notification.
        if (!member || !adminBotIsDirectCollaborator(member)) {
          return [];
        }
        const escalatedAt = notifications
          .map((notification) => notification.escalated_at ?? "")
          .toSorted()[0];
        return [
          {
            member_id: memberId,
            name: member.name,
            ...(member.slack_user_id ? { slack_user_id: member.slack_user_id } : {}),
            escalated_at: escalatedAt ?? "",
            notifications,
          },
        ];
      })
      .toSorted((left, right) => left.escalated_at.localeCompare(right.escalated_at));
    return { ok: true, status: 200, payload: { members } };
  }

  /**
   * Mark notifications read. All of the member's own, or the ids given.
   *
   * Read rather than deleted: the popup fires on unread, so acknowledging one has to stop the
   * popup without taking the sentence off the dashboard, where somebody may still want to act on
   * it. Ids that are not this member's are ignored rather than refused -- the list is scoped on
   * read, so an id from somewhere else simply matches nothing.
   */
  markMemberNotificationsRead(
    memberId: string,
    notificationIds?: readonly string[],
  ): AdminBotServiceResponse<{ read: number }> {
    if (!this.store.getLabMember(memberId)) {
      return serviceError(404, `unknown member ${memberId}`);
    }
    const wanted = notificationIds?.length ? new Set(notificationIds) : undefined;
    const readAt = new Date().toISOString();
    let read = 0;
    for (const notification of this.store.listMemberNotifications(memberId)) {
      if (notification.read_at || (wanted && !wanted.has(notification.id))) {
        continue;
      }
      this.store.saveMemberNotification({ ...notification, read_at: readAt });
      read += 1;
    }
    return { ok: true, status: 200, payload: { read } };
  }

  /**
   * A member asking the lab for something.
   *
   * The requester is taken from the authenticated session the route resolved, never from the body:
   * a request is signed by whoever sent it, and a client that could name someone else could file a
   * letter request in a colleague's name. Storing it reaches nothing outside this service, so there
   * is no approval gate between a member and their own ask.
   */
  submitLogisticsRequest(
    memberId: string,
    input: AdminBotLogisticsRequestInput,
  ): AdminBotServiceResponse<AdminBotLogisticsRequest> {
    const member = this.store.getLabMember(memberId);
    if (!member) {
      return serviceError(404, `unknown member ${memberId}`);
    }
    const prepared = prepareLogisticsRequest(
      input,
      { id: `logreq_${randomUUID()}`, member_id: member.id, member_name: member.name },
      new Date().toISOString(),
    );
    if (!prepared.ok) {
      return serviceError(400, prepared.error);
    }
    this.store.saveLogisticsRequest(prepared.request);
    this.recordAudit({
      type: "logistics_request.submitted",
      actor: member.id,
      details: {
        request_id: prepared.request.id,
        kind: prepared.request.kind,
        ...(prepared.request.deadline_at ? { deadline_at: prepared.request.deadline_at } : {}),
      },
    });
    if (prepared.request.kind === "recommendation_letters") {
      this.inviteToRecLetterChannel(member);
    }
    // Echoed back without the bytes the caller just sent us: the client has the files already, and
    // a submit that replied with 20MB of its own upload would double the cost of every send.
    return { ok: true, status: 201, payload: withoutAttachmentBytes(prepared.request) };
  }

  /**
   * The queue, most urgent first.
   *
   * `memberId` is the whole of the access decision: pass one and the reader sees their own requests
   * and nobody else's, omit it for the admin view. It is decided here rather than in the route so
   * no future caller reaches the lab-wide list by picking a different entry point -- the same
   * reason listMeetingsPageForMember exists.
   */
  listLogisticsRequests(
    memberId?: string,
  ): AdminBotServiceResponse<{ requests: AdminBotLogisticsRequest[] }> {
    const requests = this.store
      .listLogisticsRequests(memberId)
      .map(withoutAttachmentBytes)
      .toSorted(byUrgency);
    return { ok: true, status: 200, payload: { requests } };
  }

  /**
   * One request in full, file bytes included -- this is the only read that carries them.
   *
   * A member may open their own; an admin may open anybody's. `is_admin` comes from the session's
   * privilege level, and a member asking for someone else's request is told the same "unknown
   * request" an id that never existed gets: whether a colleague has asked for letters is itself
   * something they did not share.
   */
  getLogisticsRequest(
    requestId: string,
    viewer: { member_id: string; is_admin: boolean },
  ): AdminBotServiceResponse<AdminBotLogisticsRequest> {
    const request = this.store.getLogisticsRequest(requestId);
    if (!request || (!viewer.is_admin && request.member_id !== viewer.member_id)) {
      return serviceError(404, `unknown logistics request ${requestId}`);
    }
    return { ok: true, status: 200, payload: withCurrentLogisticsDeadline(request) };
  }

  /** Member Type changes waiting for their day (a grace period), and the sweep's bookkeeping. */
  scheduledMemberChanges() {
    return new ScheduledMemberChangeService(
      this.store,
      (event) => this.recordAudit(event),
      this.options.now,
    );
  }

  /** Recommendation-letter eligibility and the freeze incidents behind it. Advisory only. */
  recLetterEligibility() {
    return new RecLetterEligibilityService(
      this.store,
      (event) => this.recordAudit(event),
      this.options.now,
    );
  }

  /**
   * The lab answering: picked up, done, declined.
   *
   * Admin-only, and deliberately not the same call a member uses to withdraw -- a requester grading
   * their own request would make the column useless to the people working the queue. The note is
   * what the member reads underneath a status, so "declined" is never just a word.
   *
   * Settling a request drops its stored files: nobody is waiting on them any more, and a database
   * that backs a web UI is not where somebody's signed forms should sit indefinitely.
   */
  setLogisticsRequestStatus(
    requestId: string,
    status: AdminBotLogisticsRequestStatus,
    actor: string,
    note?: string,
  ): AdminBotServiceResponse<AdminBotLogisticsRequest> {
    const existing = this.store.getLogisticsRequest(requestId);
    if (!existing) {
      return serviceError(404, `unknown logistics request ${requestId}`);
    }
    if (status === "withdrawn") {
      return serviceError(400, "only the requester can withdraw a request");
    }
    const now = new Date().toISOString();
    // A letter the lab marks done records who said so, the same fields a student's own answer
    // fills, so the professor's view reads one way whichever side closed it.
    const stored = applyAdminLetterConfirmation(
      existing,
      clearSettledRequestFiles({
        ...existing,
        status,
        updated_at: now,
        decided_by: actor,
        decided_at: now,
        ...(note?.trim() ? { resolution_note: note.trim() } : {}),
      }),
      { id: actor, name: this.store.getLabMember(actor)?.name },
      now,
    );
    this.store.saveLogisticsRequest(stored);
    this.recordAudit({
      type: "logistics_request.status_changed",
      actor,
      details: { request_id: requestId, from: existing.status, to: status },
    });
    this.auditClearedFiles(existing, stored, actor);
    if (stored.status !== "submitted" && stored.status !== "in_progress") {
      resolveRecLetterOverdueNotification(this.store, stored.member_id, requestId, now);
    }
    return { ok: true, status: 200, payload: withoutAttachmentBytes(stored) };
  }

  /**
   * The requester taking it back.
   *
   * Marked rather than deleted: an admin who already started on a signature has to be able to see
   * that the ask was withdrawn, and a row that silently vanished from the queue would leave them
   * doing work nobody wants. The documents go with it -- a withdrawn request is not a place to keep
   * somebody's paperwork.
   */
  withdrawLogisticsRequest(
    requestId: string,
    memberId: string,
  ): AdminBotServiceResponse<AdminBotLogisticsRequest> {
    const existing = this.store.getLogisticsRequest(requestId);
    if (!existing || existing.member_id !== memberId) {
      return serviceError(404, `unknown logistics request ${requestId}`);
    }
    if (existing.status === "completed") {
      return serviceError(409, "a completed request cannot be withdrawn");
    }
    const stored = clearSettledRequestFiles({
      ...existing,
      status: "withdrawn",
      updated_at: new Date().toISOString(),
    });
    this.store.saveLogisticsRequest(stored);
    this.recordAudit({
      type: "logistics_request.withdrawn",
      actor: memberId,
      details: { request_id: requestId, kind: existing.kind },
    });
    this.auditClearedFiles(existing, stored, memberId);
    resolveRecLetterOverdueNotification(this.store, memberId, requestId, stored.updated_at);
    return { ok: true, status: 200, payload: stored };
  }

  /** The requester saying their recommendation letter went in; see service.rec-letter-overdue.ts. */
  confirmLetterSubmitted(
    requestId: string,
    memberId: string,
  ): AdminBotServiceResponse<AdminBotLogisticsRequest> {
    return confirmLetterSubmitted(this.letterConfirmDeps(), requestId, memberId);
  }

  /** The requester taking that back, which reopens the request to `submitted`. */
  undoLetterConfirmation(
    requestId: string,
    memberId: string,
  ): AdminBotServiceResponse<AdminBotLogisticsRequest> {
    return undoLetterConfirmation(this.letterConfirmDeps(), requestId, memberId);
  }

  private letterConfirmDeps(): LetterConfirmDeps {
    return {
      store: this.store,
      recordAudit: (event) => this.recordAudit(event),
      auditClearedFiles: (before, after, actor) => this.auditClearedFiles(before, after, actor),
    };
  }

  /**
   * The lab removing a request outright.
   *
   * Admin-only, and for what withdrawal cannot reach: an old request the requester will never come
   * back to close, or one filed under a program the lab no longer handles. Withdrawal stays the
   * requester's, and "declined" would put an answer on the record that nobody gave, so this is the
   * one way an admin clears a row. The audit line keeps who removed what, since the row itself is
   * gone.
   */
  deleteLogisticsRequest(
    requestId: string,
    actor: string,
  ): AdminBotServiceResponse<{ deleted: true; id: string }> {
    const existing = this.store.getLogisticsRequest(requestId);
    if (!existing || !this.store.deleteLogisticsRequest(requestId)) {
      return serviceError(404, `unknown logistics request ${requestId}`);
    }
    this.recordAudit({
      type: "logistics_request.deleted",
      actor,
      details: {
        request_id: requestId,
        kind: existing.kind,
        member_id: existing.member_id,
        status: existing.status,
      },
    });
    return { ok: true, status: 200, payload: { deleted: true, id: requestId } };
  }

  /**
   * The member correcting what they already sent.
   *
   * A resubmit rather than a patch: the form posts the whole request back, so the record is rebuilt
   * from it exactly as a first submission would be, and the deadline is re-derived rather than left
   * pointing at a date that has since been edited away. Identity and the submitted-at stamp are
   * kept -- it is the same ask, corrected, and re-stamping it would move it down a queue it has
   * been waiting in.
   */
  updateLogisticsRequest(
    requestId: string,
    memberId: string,
    input: AdminBotLogisticsRequestInput,
  ): AdminBotServiceResponse<AdminBotLogisticsRequest> {
    const existing = this.store.getLogisticsRequest(requestId);
    if (!existing || existing.member_id !== memberId) {
      return serviceError(404, `unknown logistics request ${requestId}`);
    }
    if (existing.status !== "submitted") {
      return serviceError(409, "only a request nobody has picked up yet can be edited");
    }
    const prepared = prepareLogisticsRequest(
      { ...input, kind: existing.kind },
      { id: existing.id, member_id: existing.member_id, member_name: existing.member_name },
      existing.submitted_at,
    );
    if (!prepared.ok) {
      return serviceError(400, prepared.error);
    }
    const stored: AdminBotLogisticsRequest = {
      ...prepared.request,
      updated_at: new Date().toISOString(),
    };
    this.store.saveLogisticsRequest(stored);
    this.recordAudit({
      type: "logistics_request.submitted",
      actor: memberId,
      details: { request_id: requestId, kind: stored.kind, edited: true },
    });
    return { ok: true, status: 200, payload: withoutAttachmentBytes(stored) };
  }

  /**
   * The signed document going back to the member who asked for it.
   *
   * One call does the whole close-out, because these four things are one act and a queue where they
   * can come apart is a queue with half-finished rows in it: the signed file is attached to the
   * record, mailed to the requester, the request is marked completed, and every stored file on it
   * is dropped.
   *
   * The recipient is read off the roster, never taken from the caller: an admin uploading a signed
   * form chooses the file, not who receives it. The mail itself is a typed action -- it is the one
   * part of this feature that reaches outside the service.
   */
  async fileSignedLogisticsDocument(
    requestId: string,
    actor: string,
    signed: AdminBotLogisticsAttachment[],
    note?: string,
  ): Promise<AdminBotServiceResponse<AdminBotLogisticsRequest>> {
    const existing = this.store.getLogisticsRequest(requestId);
    if (!existing) {
      return serviceError(404, `unknown logistics request ${requestId}`);
    }
    if (existing.kind !== "document_signature") {
      return serviceError(409, "only a document signature request takes a signed document back");
    }
    const invalid = validateSignedDocuments(signed);
    if (invalid) {
      return serviceError(400, invalid);
    }
    const member = this.store.getLabMember(existing.member_id);
    const recipient = member?.email?.trim();
    if (!recipient) {
      return serviceError(
        409,
        `${existing.member_name} has no email address on the roster, so the signed document cannot be sent`,
      );
    }
    const sent = await this.sendSignedDocument(existing, recipient, signed, note);
    if (!sent.ok) {
      return sent;
    }
    const now = new Date().toISOString();
    const stored = clearSettledRequestFiles({
      ...existing,
      // Recorded before the clear so the names survive it: what the request keeps is that a file
      // called this was signed and sent, which is the part anybody looks back for.
      signed_documents: signed,
      signed_sent_at: now,
      signed_sent_to: recipient,
      status: "completed",
      updated_at: now,
      decided_by: actor,
      decided_at: now,
      ...(note?.trim() ? { resolution_note: note.trim() } : {}),
    });
    this.store.saveLogisticsRequest(stored);
    this.recordAudit({
      type: "logistics_request.signed_document_sent",
      actor,
      details: {
        request_id: requestId,
        to: recipient,
        documents: signed.length,
      },
    });
    this.recordAudit({
      type: "logistics_request.status_changed",
      actor,
      details: { request_id: requestId, from: existing.status, to: "completed" },
    });
    this.auditClearedFiles(existing, stored, actor);
    return { ok: true, status: 200, payload: withoutAttachmentBytes(stored) };
  }

  /** The mail itself: one approved action, and the request is not touched until it has gone. */
  private async sendSignedDocument(
    request: AdminBotLogisticsRequest,
    recipient: string,
    signed: AdminBotLogisticsAttachment[],
    note?: string,
  ): Promise<AdminBotServiceResponse<never>> {
    const body = signedDocumentEmailBody(request, signed, note);
    const proposal = this.createProposal({
      type: "logistics.send_signed_document",
      summary: `Email ${request.member_name} the signed documents for their request`,
      target: { service: "email", channel: "email", target: recipient },
      proposed_payload: {
        to: recipient,
        subject: signedDocumentEmailSubject(request),
        body,
        attachments: signed.map((file) => ({
          name: file.name,
          ...(file.content_type ? { content_type: file.content_type } : {}),
          data_base64: file.data_base64 ?? "",
        })),
      },
      undo_plan: "Send a follow-up email correcting or retracting the signed document.",
    });
    if (!proposal.ok) {
      return serviceError(proposal.status, proposal.error.message);
    }
    const executed = await this.execute(proposal.payload.id, { dry_run: false });
    if (!executed.ok) {
      // The request is left exactly as it was: a member who never received the document must not
      // find their request marked done.
      return serviceError(502, `could not email the signed document: ${executed.error.message}`);
    }
    return { ok: true, status: 200, payload: undefined as never };
  }

  /** One audit line when a settled request stops holding files, so the drop is on the record. */
  private auditClearedFiles(
    before: AdminBotLogisticsRequest,
    after: AdminBotLogisticsRequest,
    actor: string,
  ): void {
    if (!after.files_cleared_at || before.files_cleared_at) {
      return;
    }
    this.recordAudit({
      type: "logistics_request.files_cleared",
      actor,
      details: {
        request_id: after.id,
        status: after.status,
        bytes_freed: storedRequestBytes(before),
      },
    });
  }

  listPapers(page?: AdminBotListPage & { authorMemberId?: string }): AdminBotServiceResponse<{
    papers: AdminBotPaperRecord[];
    total?: number;
    limit?: number;
    offset?: number;
  }> {
    return {
      ok: true,
      status: 200,
      payload: {
        papers: this.store.listPapers(page).map(paperForResponse),
        ...(page
          ? { total: this.store.countPapers(page), limit: page.limit, offset: page.offset }
          : {}),
      },
    };
  }

  /** One paper, in the same projection as the list it is a row of. */
  getPaper(paperId: string): AdminBotServiceResponse<AdminBotPaperRecord> {
    const paper = this.store.getPaper(paperId);
    return paper
      ? { ok: true, status: 200, payload: paperForResponse(paper) }
      : serviceError(404, "paper not found");
  }

  listConferenceAttendance(): AdminBotServiceResponse<{
    attendees: AdminBotConferenceAttendeeRecord[];
  }> {
    return {
      ok: true,
      status: 200,
      payload: { attendees: this.store.listConferenceAttendees() },
    };
  }

  /**
   * Ask one author whether two paper records are the same paper (service.duplicate-check.ts).
   *
   * A fixed email to the member's roster address, filed and sent at once: the question is AdminBot's
   * own and says nothing beyond the two titles, so no approver stands in between. Keyed on the pair
   * and the person, so asking again returns the question already sent instead of mailing twice.
   */
  async askDuplicatePaperCheck(params: {
    survivorId: string;
    duplicateId: string;
    memberId: string;
    /** The bot mailbox the question goes from. */
    account?: string;
  }): Promise<
    AdminBotServiceResponse<{ action_id: string; sent: boolean; already_asked: boolean }>
  > {
    const survivorId = params.survivorId.trim();
    const duplicateId = params.duplicateId.trim();
    if (!survivorId || !duplicateId || survivorId === duplicateId) {
      return serviceError(400, "two different paper ids are required");
    }
    const survivor = this.store.getPaper(survivorId);
    const duplicate = this.store.getPaper(duplicateId);
    if (!survivor || !duplicate) {
      return serviceError(404, `paper not found: ${survivor ? duplicateId : survivorId}`);
    }
    const member = this.store.getLabMember(params.memberId.trim());
    if (!member) {
      return serviceError(404, "member not found");
    }
    if (!this.memberOwnsPaper(member, survivor) && !this.memberOwnsPaper(member, duplicate)) {
      return serviceError(409, `${member.name} is not an author of either paper`);
    }
    const to = member.email?.trim().toLowerCase() || memberAddresses(member)[0];
    if (!to) {
      return serviceError(409, `${member.name} has no email address on the roster`);
    }
    const key = duplicateCheckAskKey(survivor.id, duplicate.id, member.id);
    const created = this.createKeyedInternalProposal(
      {
        type: "duplicate_check.ask",
        summary: `Ask ${member.name} whether "${survivor.title}" and "${duplicate.title}" are the same paper`,
        target: { service: "email", channel: "email", target: to },
        proposed_payload: {
          survivor_id: survivor.id,
          duplicate_id: duplicate.id,
          asked_member_id: member.id,
          to,
          subject: duplicateCheckSubject(survivor),
          body: duplicateCheckBody({ memberName: member.name, survivor, duplicate }),
          ...(params.account ? { account: params.account } : {}),
        },
        undo_plan: "Send a follow-up saying to ignore the question.",
        idempotency_key: key,
      },
      "duplicate_check",
      key,
    );
    if (!created.ok) {
      return created;
    }
    const id = created.payload.proposal.id;
    const ran = this.store.getExecutionResult(id);
    if (ran?.status === "executed" && !ran.dry_run) {
      return { ok: true, status: 200, payload: { action_id: id, sent: true, already_asked: true } };
    }
    const sent = await this.execute(id, { dry_run: false, idempotency_key: key });
    if (!sent.ok) {
      return sent;
    }
    return {
      ok: true,
      status: 200,
      payload: {
        action_id: id,
        sent: sent.payload.status === "executed",
        already_asked: !created.payload.created,
      },
    };
  }

  /**
   * Find paper records that look like one paper filed twice, and ask an author about each.
   *
   * Dry run unless `dryRun` is false, like the OpenReview sync: a hand-run call reports the pairs
   * and whom it would ask. A pair already asked about, or already settled either way, is skipped,
   * so a "different" is never asked again. At most `limit` questions go out per pass, so a first
   * run over a messy table does not land a dozen mails in one inbox at once.
   */
  async runDuplicatePaperChecks(params: { dryRun?: boolean; limit?: number } = {}): Promise<
    AdminBotServiceResponse<{
      dry_run: boolean;
      papers_considered: number;
      candidates: AdminBotDuplicatePaperCandidate[];
    }>
  > {
    const dryRun = params.dryRun !== false;
    const limit = Math.max(0, Math.floor(params.limit ?? duplicateCheckRunLimit));
    const roster = this.store.listLabMembers();
    const { papers, pairs } = this.withPaperTables(() => {
      const papers = this.store.listPapers();
      return {
        papers,
        pairs: likelyDuplicatePapers(
          papers.map((paper) => ({ paper, slots: this.paperRows().listPaperSlots(paper.id) })),
        ),
      };
    });
    const byId = new Map(papers.map((paper) => [paper.id, paper]));
    const settled = this.settledDuplicatePairs();
    const candidates: AdminBotDuplicatePaperCandidate[] = [];
    let asked = 0;
    for (const pair of pairs) {
      const survivor = byId.get(pair.survivor_id);
      const duplicate = byId.get(pair.duplicate_id);
      if (!survivor || !duplicate || settled.has(duplicatePairKey(survivor.id, duplicate.id))) {
        continue;
      }
      // The survivor's first full member, else the duplicate's: whoever filed either knows.
      const recipient =
        paperflowRecipient(survivor, roster, this.options.paperflowPriorityMemberId) ??
        paperflowRecipient(duplicate, roster, this.options.paperflowPriorityMemberId);
      const base = {
        survivor_id: survivor.id,
        survivor_title: survivor.title,
        duplicate_id: duplicate.id,
        duplicate_title: duplicate.title,
        reason: pair.reason,
      };
      if (!recipient) {
        candidates.push({
          ...base,
          status: "unroutable",
          detail: "no full member on either author list",
        });
        continue;
      }
      const who = { member_id: recipient.member.id, member_name: recipient.member.name };
      if (dryRun) {
        candidates.push({ ...base, ...who, status: "would_ask" });
        continue;
      }
      if (asked >= limit) {
        candidates.push({ ...base, ...who, status: "deferred", detail: "over this pass's cap" });
        continue;
      }
      asked += 1;
      const sent = await this.askDuplicatePaperCheck({
        survivorId: survivor.id,
        duplicateId: duplicate.id,
        memberId: recipient.member.id,
      });
      candidates.push(
        sent.ok
          ? {
              ...base,
              ...who,
              status: sent.payload.sent ? "asked" : "failed",
              action_id: sent.payload.action_id,
            }
          : { ...base, ...who, status: "failed", detail: sent.error.message },
      );
    }
    return {
      ok: true,
      status: 200,
      payload: { dry_run: dryRun, papers_considered: papers.length, candidates },
    };
  }

  /**
   * Pairs that need no question: one already went out (to anybody, in either order), or a merge
   * or close settled it. Not bounded by the reply lookback: a pair asked a year ago and never
   * answered is still a pair somebody was asked about.
   */
  private settledDuplicatePairs(): Set<string> {
    const settled = new Set<string>();
    for (const type of [
      "duplicate_check.ask",
      "duplicate_check.merge",
      "duplicate_check.close",
    ] as const) {
      for (const proposal of this.store.listProposalsByType(type)) {
        const ran = this.store.getExecutionResult(proposal.id);
        if (ran?.status !== "executed" || ran.dry_run) {
          continue;
        }
        const pair =
          type === "duplicate_check.ask"
            ? parseDuplicateCheckAsk(proposal)
            : parseDuplicateCheckOutcome(proposal);
        if (pair) {
          settled.add(duplicatePairKey(pair.survivor_id, pair.duplicate_id));
        }
      }
    }
    return settled;
  }

  /** Duplicate checks that went out inside the lookback, newest first. */
  listDuplicateCheckSends(now: Date = new Date()): DuplicateCheckSent[] {
    const since = now.getTime() - duplicateCheckLookbackDays * 24 * 60 * 60 * 1000;
    const sends: DuplicateCheckSent[] = [];
    for (const proposal of this.store.listProposalsByType("duplicate_check.ask")) {
      const ask = parseDuplicateCheckAsk(proposal);
      const ran = this.store.getExecutionResult(proposal.id);
      if (!ask || ran?.status !== "executed" || ran.dry_run) {
        continue;
      }
      if (Date.parse(ran.executed_at) < since) {
        continue;
      }
      sends.push({
        ...ask,
        action_id: proposal.id,
        sent_at: ran.executed_at,
        ...(ran.artifacts?.gmail_thread_id
          ? { gmail_thread_id: ran.artifacts.gmail_thread_id }
          : {}),
        ...(ran.artifacts?.rfc_message_id ? { rfc_message_id: ran.artifacts.rfc_message_id } : {}),
      });
    }
    return sends.toSorted((a, b) => b.sent_at.localeCompare(a.sent_at));
  }

  /** The executed merge or close that settled a pair, if any. */
  private duplicateCheckOutcome(
    survivorId: string,
    duplicateId: string,
  ): { action_id: string; payload: DuplicateCheckOutcomePayload } | undefined {
    for (const type of ["duplicate_check.merge", "duplicate_check.close"] as const) {
      for (const proposal of this.store.listProposalsByType(type)) {
        const payload = parseDuplicateCheckOutcome(proposal);
        const ran = this.store.getExecutionResult(proposal.id);
        if (
          payload?.survivor_id === survivorId &&
          payload.duplicate_id === duplicateId &&
          ran?.status === "executed" &&
          !ran.dry_run
        ) {
          return { action_id: proposal.id, payload };
        }
      }
    }
    return undefined;
  }

  /**
   * Act on a reply to a duplicate check: merge on "same", close on "different", anything else to
   * the email review queue with the question's id in the reason.
   *
   * `mode: "none"` means the mail is not on any duplicate check's thread, and the caller goes on to
   * its other handlers. Every other mode means the mail was this handler's.
   */
  async answerDuplicateCheck(params: {
    messageId: string;
    threadId: string;
    sender: string;
    subject?: string;
    receivedAt?: string;
    reading?: DuplicateCheckReading;
    senderEvidence?: ReminderReplySenderEvidence;
    nowIso?: string;
  }): Promise<
    AdminBotServiceResponse<{
      mode: "none" | "merged" | "closed" | "review" | "duplicate";
      ask_action_id?: string;
      outcome_action_id?: string;
      why?: string;
    }>
  > {
    const nowIso = params.nowIso ?? new Date().toISOString();
    const ask = this.listDuplicateCheckSends(new Date(nowIso)).find(
      (send) => send.gmail_thread_id && send.gmail_thread_id === params.threadId,
    );
    if (!ask) {
      return { ok: true, status: 200, payload: { mode: "none" } };
    }
    const toReview = (why: string, outcomeActionId?: string) => {
      this.store.saveEmailReview({
        message_id: params.messageId,
        thread_id: params.threadId,
        sender: params.sender,
        ...(params.subject ? { subject: params.subject } : {}),
        category: "duplicate_check",
        reason: `duplicate check ${ask.action_id} (${ask.survivor_id} / ${ask.duplicate_id}): ${why}`,
        ...(params.receivedAt ? { received_at: params.receivedAt } : {}),
        updated_at: nowIso,
      });
      return {
        ok: true as const,
        status: 200,
        payload: {
          mode: "review" as const,
          ask_action_id: ask.action_id,
          ...(outcomeActionId ? { outcome_action_id: outcomeActionId } : {}),
          why,
        },
      };
    };
    const address = bareAddress(params.sender);
    const member = this.store
      .listLabMembers()
      .find((candidate) => memberAddresses(candidate).includes(address));
    const survivor = this.store.getPaper(ask.survivor_id);
    const duplicate = this.store.getPaper(ask.duplicate_id);
    const isAuthor = Boolean(
      member &&
      ((survivor && this.memberOwnsPaper(member, survivor)) ||
        (duplicate && this.memberOwnsPaper(member, duplicate))),
    );
    const verdict = duplicateCheckVerdict({
      ask,
      evidence: params.senderEvidence,
      sender: params.sender,
      member: member ? { name: member.name, addresses: memberAddresses(member) } : undefined,
      isAuthor,
      reading: params.reading,
    });
    const settled = this.duplicateCheckOutcome(ask.survivor_id, ask.duplicate_id);
    if (settled) {
      // Already answered. The same reply seen again, or another author saying the same thing, is
      // nothing new; a different answer after the fact is for an admin to look at.
      if (
        settled.payload.message_id === params.messageId ||
        (verdict.ok && verdict.answer === settled.payload.answer)
      ) {
        return {
          ok: true,
          status: 200,
          payload: {
            mode: "duplicate",
            ask_action_id: ask.action_id,
            outcome_action_id: settled.action_id,
          },
        };
      }
      return toReview(
        `already answered "${settled.payload.answer}" (${settled.action_id})`,
        settled.action_id,
      );
    }
    if (!verdict.ok) {
      return toReview(verdict.why);
    }
    if (!survivor || !duplicate) {
      return toReview("one of the two papers no longer exists");
    }
    const key = duplicateCheckOutcomeKey(ask.survivor_id, ask.duplicate_id);
    const merge = verdict.answer === "same";
    const created = this.createKeyedInternalProposal(
      {
        type: merge ? "duplicate_check.merge" : "duplicate_check.close",
        summary: merge
          ? `Merge "${duplicate.title}" (${duplicate.id}) into "${survivor.title}" (${survivor.id}): ${member!.name} replied "same"`
          : `Keep "${survivor.title}" and "${duplicate.title}" apart: ${member!.name} replied "different"`,
        target: { service: "adminbot", channel: "adminbot", target: survivor.id },
        proposed_payload: {
          ask_action_id: ask.action_id,
          survivor_id: survivor.id,
          duplicate_id: duplicate.id,
          member_id: member!.id,
          message_id: params.messageId,
          thread_id: params.threadId,
          answer: verdict.answer,
        } satisfies DuplicateCheckOutcomePayload,
        undo_plan: merge
          ? "Recreate the duplicate record from the paper.merged audit event."
          : "Ask again.",
        idempotency_key: key,
      },
      "duplicate_check",
      key,
    );
    if (!created.ok) {
      return toReview(`could not file the ${merge ? "merge" : "close"}: ${created.error.message}`);
    }
    const id = created.payload.proposal.id;
    const ran = await this.execute(id, { dry_run: false, idempotency_key: key });
    if (!ran.ok || ran.payload.status !== "executed") {
      return toReview(
        `the ${merge ? "merge" : "close"} did not run: ${ran.ok ? "not executed" : ran.error.message}`,
        id,
      );
    }
    return {
      ok: true,
      status: 200,
      payload: {
        mode: merge ? "merged" : "closed",
        ask_action_id: ask.action_id,
        outcome_action_id: id,
      },
    };
  }

  /** Why a duplicate-check ask may not go out as written, or undefined when it may. */
  private duplicateCheckAskProblem(proposal: AdminBotStoredProposal): string | undefined {
    const ask = parseDuplicateCheckAsk(proposal);
    if (!ask) {
      return "duplicate check payload is invalid";
    }
    const survivor = this.store.getPaper(ask.survivor_id);
    const duplicate = this.store.getPaper(ask.duplicate_id);
    const member = this.store.getLabMember(ask.asked_member_id);
    if (!survivor || !duplicate || !member) {
      return "a paper or the member in the duplicate check no longer exists";
    }
    if (!memberAddresses(member).includes(ask.to.trim().toLowerCase())) {
      return "the duplicate check is not addressed to the member's roster address";
    }
    if (!this.memberOwnsPaper(member, survivor) && !this.memberOwnsPaper(member, duplicate)) {
      return `${member.name} is not an author of either paper`;
    }
    if (
      ask.subject !== duplicateCheckSubject(survivor) ||
      ask.body !== duplicateCheckBody({ memberName: member.name, survivor, duplicate })
    ) {
      return "the duplicate check is not the fixed question for these papers";
    }
    return undefined;
  }

  /**
   * Run a `duplicate_check.merge` or `.close`, re-checked against the live records. Called inside
   * one store transaction, so a merge is all of it or none of it.
   */
  private executeDuplicateCheckOutcome(
    proposal: AdminBotStoredProposal,
  ): AdminBotServiceResponse<Record<string, string>> {
    const outcome = parseDuplicateCheckOutcome(proposal);
    if (!outcome) {
      return serviceError(400, "duplicate check outcome payload is invalid");
    }
    const askProposal = this.store.getProposal(outcome.ask_action_id);
    const ask = askProposal ? parseDuplicateCheckAsk(askProposal) : undefined;
    const asked = askProposal ? this.store.getExecutionResult(askProposal.id) : undefined;
    if (
      !ask ||
      asked?.status !== "executed" ||
      asked.dry_run ||
      ask.survivor_id !== outcome.survivor_id ||
      ask.duplicate_id !== outcome.duplicate_id ||
      asked.artifacts?.gmail_thread_id !== outcome.thread_id
    ) {
      return serviceError(409, "the outcome does not answer a duplicate check that was sent");
    }
    const survivor = this.store.getPaper(outcome.survivor_id);
    const duplicate = this.store.getPaper(outcome.duplicate_id);
    const member = this.store.getLabMember(outcome.member_id);
    if (!member) {
      return serviceError(404, "member not found");
    }
    if (
      !(survivor && this.memberOwnsPaper(member, survivor)) &&
      !(duplicate && this.memberOwnsPaper(member, duplicate))
    ) {
      return serviceError(409, `${member.name} is not an author of either paper`);
    }
    if (outcome.answer === "different") {
      this.recordAudit({
        type: "duplicate_check.closed",
        action_id: proposal.id,
        actor: "adminbot",
        details: {
          survivor_id: outcome.survivor_id,
          duplicate_id: outcome.duplicate_id,
          member_id: member.id,
          message_id: outcome.message_id,
        },
      });
      return {
        ok: true,
        status: 200,
        payload: { survivor_id: outcome.survivor_id, duplicate_id: outcome.duplicate_id },
      };
    }
    if (!survivor || !duplicate) {
      return serviceError(404, "one of the two papers no longer exists");
    }
    const nowIso = new Date().toISOString();
    const carried = duplicateCarryOver({
      survivorId: survivor.id,
      survivor: {
        slots: this.store.listPaperSlots(survivor.id),
        evidence: this.store.listPaperflowEvidence(survivor.id),
        weeklyUpdates: this.store.listPaperWeeklyUpdates({ paperId: survivor.id }),
        drafts: this.store.listSocialDrafts(survivor.id),
        attendees: this.store.listConferenceAttendees(survivor.id),
        reimbursements: this.store.listPaperReimbursements(survivor.id),
      },
      duplicate: {
        slots: this.store.listPaperSlots(duplicate.id),
        evidence: this.store.listPaperflowEvidence(duplicate.id),
        weeklyUpdates: this.store.listPaperWeeklyUpdates({ paperId: duplicate.id }),
        drafts: this.store.listSocialDrafts(duplicate.id),
        consents: (draftId) => this.store.listSocialConsents(draftId),
        attendees: this.store.listConferenceAttendees(duplicate.id),
        reimbursements: this.store.listPaperReimbursements(duplicate.id),
      },
      newDraftId: () => `draft_${randomUUID()}`,
    });
    // The duplicate goes first: its child rows are deleted with it, and the copies written after
    // carry the survivor's id, so nothing is left pointing at a record that is gone.
    this.store.deletePaper(duplicate.id);
    this.store.savePaper(mergedPaperRecord(survivor, duplicate, nowIso));
    carried.slots.forEach((row) => this.store.savePaperSlot(row));
    carried.evidence.forEach((row) => this.store.savePaperflowEvidence(row));
    carried.weeklyUpdates.forEach((row) => this.store.savePaperWeeklyUpdate(row));
    for (const { draft, consents } of carried.drafts) {
      this.store.saveSocialDraft(draft);
      consents.forEach((consent) => this.store.saveSocialConsent(consent));
    }
    carried.attendees.forEach((row) => this.store.saveConferenceAttendee(row));
    carried.reimbursements.forEach((row) => this.store.savePaperReimbursement(row));
    const counts = {
      slots: String(carried.slots.length),
      evidence: String(carried.evidence.length),
      weekly_updates: String(carried.weeklyUpdates.length),
      social_drafts: String(carried.drafts.length),
      attendees: String(carried.attendees.length),
      reimbursements: String(carried.reimbursements.length),
    };
    this.recordAudit({
      type: "paper.merged",
      action_id: proposal.id,
      actor: "adminbot",
      details: {
        survivor_id: survivor.id,
        duplicate_id: duplicate.id,
        duplicate_submission_id: duplicateSubmissionId(duplicate),
        member_id: member.id,
        message_id: outcome.message_id,
        // The whole retired record, as lab_member.merged keeps it: a merge has no undo, and the id
        // alone would not be enough to put back what was folded in.
        retired_record: duplicate,
        carried: counts,
      },
    });
    return {
      ok: true,
      status: 200,
      payload: { survivor_id: survivor.id, duplicate_id: duplicate.id, ...counts },
    };
  }

  /**
   * Remove a paper and everything hanging off it.
   *
   * `origin` names the person, for the same reason upsertPaper takes one: this used to record
   * `actor: paperId`, so the audit trail said a paper deleted itself. Deletion is the one paper
   * write that cannot be inspected afterwards -- the record is gone -- which makes the actor on
   * the audit row the only surviving answer to "who did this".
   */
  deletePaper(
    paperId: string,
    origin: AdminBotWriteOrigin = {},
  ): AdminBotServiceResponse<{ deleted: true; paper_id: string }> {
    const paper = this.store.getPaper(paperId);
    if (!paper) {
      return serviceError(404, "paper not found: " + paperId);
    }
    this.store.deletePaper(paperId);
    this.recordAudit({
      type: "paper.deleted",
      ...(origin.actor ? { actor: origin.actor } : {}),
      details: { paper_id: paperId, title: paper.title },
    });
    return { ok: true, status: 200, payload: { deleted: true, paper_id: paperId } };
  }

  /**
   * A member deleting a paper they own.
   *
   * Same ownership rule as upsertOwnPaper, checked against the stored record: a member who can
   * edit a paper can also remove one they filed by mistake, and a member who cannot edit it must
   * not be able to erase somebody else's work.
   */
  deleteOwnPaper(
    memberId: string,
    paperId: string,
  ): AdminBotServiceResponse<{ deleted: true; paper_id: string }> {
    const member = this.store.getLabMember(memberId);
    if (!member) {
      return serviceError(404, "member not found");
    }
    const paper = this.store.getPaper(paperId);
    if (!paper) {
      return serviceError(404, "paper not found: " + paperId);
    }
    if (!this.memberOwnsPaper(member, paper)) {
      return serviceError(403, "members can only delete papers they authored");
    }
    return this.deletePaper(paperId, { source: "member", actor: memberId });
  }

  listPaperNudges(nowIso = new Date().toISOString()): AdminBotServiceResponse<{
    nudges: AdminBotPaperNudge[];
  }> {
    return {
      ok: true,
      status: 200,
      payload: {
        nudges: this.store.listPapers().flatMap((paper) => duePaperNudges(paper, nowIso)),
      },
    };
  }

  // Where members are: Slack first, then the roster location, then the last sign-in's
  // geolocation. Reads stamped state: refreshing from Slack is refreshMemberMap's job, not a page
  // load's, so opening the map never waits on 144 API calls. `loginCity` is the caller's
  // entitlement to inferred cities; see BuildMemberMapOptions.
  private readonly memberMapCache = memberMapMemo();

  /** Centroids for device cities beyond the gazetteer, from GeoNames when it is configured. */
  private readonly resolveMapCity: AdminBotCityCentroidResolver = (city, region, country) =>
    this.options.reverseGeocoder?.centroid(city, region, country);

  /** Changes when the GeoNames table does, so a map ETag and the memo both turn over. */
  memberMapPlacesVersion(): number {
    return this.options.reverseGeocoder?.version() ?? 0;
  }

  private memberMapPlaces() {
    return {
      resolveCity: this.resolveMapCity,
      placesVersion: this.memberMapPlacesVersion(),
    };
  }

  memberMap(options: { loginCity?: boolean } = {}): AdminBotServiceResponse<AdminBotMemberMap> {
    return {
      ok: true,
      status: 200,
      payload: this.memberMapCache(this.store, {
        loginCity: options.loginCity ?? false,
        ...this.memberMapPlaces(),
      }),
    };
  }

  /**
   * The passive "Use my precise location" control and its silent refresh: reduce a position the
   * member's own browser reported to the nearest GeoNames city, and stamp only that.
   *
   * The coordinates are read here, handed to the geocoder and dropped. They are never written to
   * the member, the location history, an audit row or a log line, and they are never echoed back:
   * the response carries the city, region and country alone. A failure is logged server-side in
   * words that name no position, and the member sees nothing.
   *
   * Only for "auto" members: "stated" chose to be placed by their own words alone and "hidden" to
   * be off the map, so for both the position is discarded unread. Writes when the city changes,
   * else at most once per UTC day, like the IP reading. A new city may make an intro possible, so it
   * starts the same work a new IP city does (onLoginLocated).
   */
  async recordDeviceLocation(
    memberId: string,
    input: unknown,
  ): Promise<
    AdminBotServiceResponse<{
      recorded: boolean;
      skipped?: "visibility" | "unavailable" | "unplaced";
      city?: string;
      region?: string;
      country?: string;
      located_at?: string;
    }>
  > {
    const member = this.store.getLabMember(memberId);
    if (!member) {
      return { ok: false, status: 404, error: { message: "member not found" } };
    }
    if (memberMapVisibility(member) !== "auto") {
      return { ok: true, status: 200, payload: { recorded: false, skipped: "visibility" } };
    }
    const body = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
    const lat = typeof body.lat === "number" ? body.lat : Number.NaN;
    const lon = typeof body.lon === "number" ? body.lon : Number.NaN;
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lon) ||
      Math.abs(lat) > 90 ||
      Math.abs(lon) > 180
    ) {
      return serviceError(400, "lat and lon must be numbers in range");
    }
    const geocoder = this.options.reverseGeocoder;
    if (!geocoder) {
      return { ok: true, status: 200, payload: { recorded: false, skipped: "unavailable" } };
    }
    let place: Awaited<ReturnType<ReverseGeocoder["nearest"]>>;
    try {
      place = await geocoder.nearest(lat, lon);
    } catch {
      console.warn("AdminBot device location: reverse geocoding failed");
      return { ok: true, status: 200, payload: { recorded: false, skipped: "unavailable" } };
    }
    if (!place) {
      return { ok: true, status: 200, payload: { recorded: false, skipped: "unplaced" } };
    }
    const now = this.options.now?.() ?? new Date();
    const at = now.toISOString();
    const sameCity =
      member.device_city?.trim() === place.city &&
      (member.device_country?.trim() ?? "") === place.country;
    const sameDay = member.device_located_at?.slice(0, 10) === at.slice(0, 10);
    const answer = {
      city: place.city,
      ...(place.region ? { region: place.region } : {}),
      country: place.country,
    };
    if (sameCity && sameDay) {
      return {
        ok: true,
        status: 200,
        payload: { recorded: false, ...answer, located_at: member.device_located_at! },
      };
    }
    this.store.patchLabMemberAuthFields(memberId, {
      device_city: place.city,
      // Written as "" rather than left out, so a city with no region clears the previous one's.
      device_region: place.region ?? "",
      device_country: place.country,
      device_located_at: at,
      updated_at: at,
    });
    // The timeline row, under the same rule as the stamp above: a new city, or the first reading of
    // the UTC day ("still here"). City, region and country only -- the coordinates stop at the
    // geocoder and are not passed on.
    const entry = deviceObservationFor({
      memberId,
      city: place.city,
      ...(place.region ? { region: place.region } : {}),
      country: place.country,
      observedAt: at,
      ...(member.last_device_tz ? { zone: member.last_device_tz } : {}),
    });
    if (entry) {
      this.store.appendMemberLocation(entry);
    }
    if (!sameCity) {
      void this.onLoginLocated(memberId).catch(() => {
        console.warn("AdminBot device location: follow-up intros failed");
      });
    }
    return { ok: true, status: 200, payload: { recorded: true, ...answer, located_at: at } };
  }

  /**
   * What the member's browser said about the location permission (POST
   * /profile/location-permission): "granted", "denied" (blocked) or "dismissed" (closed or ignored).
   * A state, never a position. Writes only when it changed, so the stamp says since when; the
   * page also sends only on a change. Only for "auto" members, the only ones the page asks.
   */
  recordLocationPermission(
    memberId: string,
    input: unknown,
  ): AdminBotServiceResponse<{ recorded: boolean; state?: AdminBotLocationPermission }> {
    const member = this.store.getLabMember(memberId);
    if (!member) {
      return serviceError(404, "member not found");
    }
    const body = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
    const state = adminBotLocationPermissions.find((known) => known === body.state);
    if (!state) {
      return serviceError(400, `state must be one of ${adminBotLocationPermissions.join(", ")}`);
    }
    if (memberMapVisibility(member) !== "auto") {
      return { ok: true, status: 200, payload: { recorded: false } };
    }
    if (member.location_permission === state) {
      return { ok: true, status: 200, payload: { recorded: false, state } };
    }
    const at = (this.options.now?.() ?? new Date()).toISOString();
    this.store.patchLabMemberAuthFields(memberId, {
      location_permission: state,
      location_permission_at: at,
    });
    return { ok: true, status: 200, payload: { recorded: true, state } };
  }

  // The admin coverage panel: which signal places each active member, and who is placed only by
  // something weak. Reads the same memoised admin map the Map tab gets, so the two always agree.
  memberMapCoverage(now: Date = new Date()): AdminBotServiceResponse<AdminBotMapCoverage> {
    return {
      ok: true,
      status: 200,
      payload: buildMapCoverage(this.store.listLabMembers(), {
        now,
        map: this.memberMapCache(this.store, { loginCity: true, now, ...this.memberMapPlaces() }),
      }),
    };
  }

  /**
   * Runs one nudge campaign (workflows/nudges/campaign.ts) against the roster: the module filters,
   * previews and guards; this supplies the send (sendMemberNudge, one member at a time), the ledger
   * stamp and the audit row.
   */
  private async runNudgeCampaign(
    campaign: AdminBotNudgeCampaign,
    mode: AdminBotNudgeCampaignMode,
    actor: string,
    members: readonly AdminBotLabMember[] = this.store.listLabMembers(),
  ): Promise<AdminBotNudgeCampaignResult | AdminBotNudgeCampaignRefusal> {
    const now = this.options.now?.() ?? new Date();
    return runNudgeCampaign(campaign, mode, {
      members,
      ledger: this.store.listNudgeLedger(campaign.key),
      headProfessorMemberId: this.resolveSettings().head_professor_member_id,
      now,
      paceMs: this.options.nudgeCampaignPaceMs,
      send: async ({ member, message }) => {
        const result = await this.sendMemberNudge(
          {
            channel: "slack",
            recipient_member_ids: [member.id],
            message,
            optional: true,
            kind: campaign.notification.kind,
            title: campaign.notification.title,
            ...(campaign.notification.tab ? { tab: campaign.notification.tab } : {}),
            ...(campaign.notification.important ? { important: true } : {}),
          },
          actor,
          { appendPortalLink: campaign.appendPortalLink !== false },
        );
        if (!result.ok) {
          return { delivered: false, reason: result.error.message };
        }
        // Stamped only when the message may have reached them (see nudgeReachedMember): a
        // kill-switched send used to count as delivered here because nothing was "skipped", which
        // recorded a nudge nobody received and held back the next one for the whole cooldown.
        if (nudgeReachedMember(result.payload, member.id)) {
          return { delivered: true };
        }
        const reason =
          result.payload.skipped[0]?.reason ??
          result.payload.deliveries?.find((delivery) => delivery.member_id === member.id)
            ?.outcome ??
          "not delivered";
        return { delivered: false, reason };
      },
      stamp: (memberId, nowIso) => {
        const subjectId = campaignSubjectId(campaign.key);
        const existing = this.store
          .listNudgeLedger(campaign.key)
          .find((entry) => entry.subject_id === subjectId && entry.member_id === memberId);
        this.store.saveNudgeLedgerEntry({
          domain: campaign.key,
          subject_id: subjectId,
          member_id: memberId,
          last_nudged_at: nowIso,
          nudge_count: (existing?.nudge_count ?? 0) + 1,
          ...(existing?.snoozed_until ? { snoozed_until: existing.snoozed_until } : {}),
        });
      },
      audit: (memberId) =>
        this.recordAudit({
          type: "nudge_campaign.sent",
          actor,
          details: { campaign: campaign.key, member_id: memberId, dry_run: false },
        }),
    });
  }

  /** Every nudge campaign, with how many members it has reached and when it last sent. */
  listNudgeCampaigns(): AdminBotServiceResponse<{
    campaigns: Array<
      AdminBotNudgeCampaignInfo & { members_reached: number; last_sent_at?: string }
    >;
  }> {
    const campaigns = ADMINBOT_NUDGE_CAMPAIGNS.map((info) => {
      const rows = this.store
        .listNudgeLedger(info.key)
        .filter(
          (entry) => entry.subject_id === campaignSubjectId(info.key) && entry.last_nudged_at,
        );
      const lastSent = rows
        .map((entry) => entry.last_nudged_at as string)
        .toSorted()
        .at(-1);
      return {
        ...info,
        members_reached: rows.length,
        ...(lastSent ? { last_sent_at: lastSent } : {}),
      };
    });
    return { ok: true, status: 200, payload: { campaigns } };
  }

  // Re-reads every member's Slack profile and stamps what it finds. A member Slack has
  // nothing for is cleared rather than left stale: keeping an old value would quietly
  // outrank their roster location forever.
  async refreshMemberMap(
    fetchSlackLocations: (slackUserIds: string[]) => Promise<ReadonlyMap<string, string>>,
    actor: string,
  ): Promise<AdminBotServiceResponse<{ checked: number; updated: number }>> {
    const members = this.store.listLabMembers().filter((member) => member.slack_user_id);
    const ids = members.flatMap((member) => (member.slack_user_id ? [member.slack_user_id] : []));
    const located = await fetchSlackLocations(ids);
    const now = new Date().toISOString();
    let updated = 0;
    for (const member of members) {
      const next = located.get(member.slack_user_id ?? "")?.trim() || undefined;
      if ((member.slack_location ?? undefined) === next) {
        continue;
      }
      const stored: AdminBotLabMember = { ...member, updated_at: now };
      if (next) {
        stored.slack_location = next;
        stored.slack_location_updated_at = now;
      } else {
        delete stored.slack_location;
        delete stored.slack_location_updated_at;
      }
      this.store.saveLabMember(stored);
      if (stored.slack_location) {
        // Slack is a third opinion, not the profile: recorded as its own source so the timeline
        // shows where each claim came from, and never compared against the profile for drift.
        this.recordMemberLocation({
          memberId: stored.id,
          source: "slack_profile",
          raw: stored.slack_location,
          // A Slack profile string names a place, not a zone, so there is usually nothing to render
          // the collection time in; the member's own stated zone is used when they have set one, and
          // otherwise the local stamp is left off rather than guessed from the place text.
          ...(stored.timezone ? { zone: stored.timezone } : {}),
        });
      }
      updated += 1;
    }
    this.recordAudit({
      type: "member_map.refreshed",
      actor,
      details: { checked: ids.length, updated },
    });
    return { ok: true, status: 200, payload: { checked: ids.length, updated } };
  }

  // Keeps two profile fields current from Slack: backfills `slack_user_id` for members the
  // roster has never linked (by email match against the workspace directory), then re-reads
  // Slack's `tz` for every member who now has one and stamps it onto `timezone`. Like
  // refreshMemberMap, a member Slack has nothing for is cleared rather than left stale -- an
  // account that left the workspace should not keep outranking a member's own updated timezone
  // forever. slack_user_id itself is only ever added, never removed, since resolution can only
  // ever confirm a link, not disprove one.
  async refreshMemberDirectoryFromSlack(
    deps: {
      resolveSlackUserIdsByEmail?: (emails: string[]) => Promise<ReadonlyMap<string, string>>;
      // A present key means Slack answered for that user: a string is their zone, `null` is
      // "Slack has none". An *absent* key means the lookup never succeeded, which must never be
      // read as an answer -- see the clearing rule below.
      fetchSlackTimezones?: (slackUserIds: string[]) => Promise<ReadonlyMap<string, string | null>>;
      // Messages each member sent inside the activity window. Same present/absent contract as the
      // timezone reader: an absent key means the sweep could not measure that member, which must
      // never be stored as zero -- zero is "we looked and they said nothing", and the badge reads
      // the two differently.
      // Takes the channels to read as well as the members to count: Slack has no "messages by
      // user" endpoint a bot token can call, so the only route is reading channels and tallying by
      // author, and the store is what knows which channels the lab tracks.
      fetchSlackMessageCounts?: (
        slackUserIds: string[],
        channelIds: string[],
      ) => Promise<ReadonlyMap<string, number>>;
    },
    actor: string,
  ): Promise<
    AdminBotServiceResponse<{
      idsResolved: number;
      timezonesChecked: number;
      timezonesUpdated: number;
      activityChecked: number;
    }>
  > {
    const now = new Date().toISOString();
    let idsResolved = 0;
    if (deps.resolveSlackUserIdsByEmail) {
      const unlinked = this.store
        .listLabMembers()
        .filter(
          (member): member is AdminBotLabMember & { email: string } =>
            !member.slack_user_id && Boolean(member.email),
        );
      const resolved = await deps.resolveSlackUserIdsByEmail(
        unlinked.map((member) => member.email),
      );
      for (const member of unlinked) {
        const slackUserId = resolved.get(member.email.trim().toLowerCase());
        if (!slackUserId) {
          continue;
        }
        this.store.saveLabMember({ ...member, slack_user_id: slackUserId, updated_at: now });
        idsResolved += 1;
      }
    }
    for (const member of this.store.listLabMembers()) {
      this.inviteLinkedMemberToActiveChannels(member);
    }
    let timezonesChecked = 0;
    let timezonesUpdated = 0;
    if (deps.fetchSlackTimezones) {
      const members = this.store.listLabMembers().filter((member) => member.slack_user_id);
      const ids = members.flatMap((member) => (member.slack_user_id ? [member.slack_user_id] : []));
      const timezones = await deps.fetchSlackTimezones(ids);
      for (const member of members) {
        const slackUserId = member.slack_user_id ?? "";
        // Not asked, or the ask failed. Clearing here is how a transport problem used to wipe a
        // roster: an empty result is indistinguishable from "Slack knows nothing about anyone",
        // and timezone is a mandatory field, so a failed refresh quietly made every profile
        // incomplete. Absent means unknown, and unknown leaves the stored value alone.
        if (!timezones.has(slackUserId)) {
          continue;
        }
        timezonesChecked += 1;
        const answer = timezones.get(slackUserId);
        const next = answer?.trim() || undefined;
        // `slack_tz` is the device's zone, dated, for the map's timezone step and cross-check. It
        // is re-stamped when it changes and when the stamp is a week old, so a daily sync of an
        // unmoved roster writes each member about once a week rather than every day, and a stamp
        // past SLACK_TZ_FRESH_DAYS means the sync stopped seeing the zone.
        const restamp =
          Boolean(next) &&
          (member.slack_tz !== next ||
            !member.slack_tz_observed_at ||
            Date.parse(now) - Date.parse(member.slack_tz_observed_at) >= SLACK_TZ_RESTAMP_MS);
        const timezoneChanged = (member.timezone ?? undefined) !== next;
        if (!timezoneChanged && !restamp) {
          continue;
        }
        const stored: AdminBotLabMember = { ...member, updated_at: now };
        if (restamp && next) {
          stored.slack_tz = next;
          stored.slack_tz_observed_at = now;
        }
        if (!timezoneChanged) {
          this.store.saveLabMember(stored);
          // The roster zone already matched (typed by the member, say), but Slack's is new to us:
          // still a change in what the device reports, so it goes on the timeline.
          if (next && member.slack_tz !== next) {
            this.recordMemberLocation({
              memberId: stored.id,
              source: "slack_timezone",
              raw: next,
              timezone: next,
              zone: next,
            });
          }
          continue;
        }
        if (next) {
          stored.timezone = next;
        } else {
          delete stored.timezone;
        }
        this.store.saveLabMember(stored);
        timezonesUpdated += 1;
        // The field above is the current zone and overwrites itself; this is the timeline. Slack's
        // `tz` follows a laptop across a border without anyone typing anything, which makes it the
        // only location-ish signal that keeps arriving for a member who never signs in to AdminBot
        // -- and a member who never signs in is exactly who the login_ip path cannot see.
        //
        // Recorded only on change, like every other observation, so a daily sync of a roster that
        // has not moved appends nothing. A cleared zone is deliberately not an observation: Slack
        // having no answer is not evidence that somebody went anywhere.
        if (next) {
          this.recordMemberLocation({
            memberId: stored.id,
            source: "slack_timezone",
            raw: next,
            timezone: next,
            // The Slack `tz` is itself the IANA zone, so the collection instant is stamped in the
            // very clock this observation is about.
            zone: next,
          });
        }
      }
    }
    this.recordAudit({
      type: "member_directory.slack_synced",
      actor,
      details: { idsResolved, timezonesChecked, timezonesUpdated },
    });
    // Message counts, stamped last so a member linked earlier in this same pass is included.
    let activityChecked = 0;
    if (deps.fetchSlackMessageCounts) {
      const linked = this.store
        .listLabMembers()
        .filter((member): member is AdminBotLabMember & { slack_user_id: string } =>
          Boolean(member.slack_user_id?.trim()),
        );
      if (linked.length) {
        const channelIds = this.store
          .listSlackChannelNamingRecords()
          .map((record) => record.channel_id)
          .filter(Boolean);
        const counts = await deps.fetchSlackMessageCounts(
          linked.map((member) => member.slack_user_id),
          channelIds,
        );
        for (const member of linked) {
          const count = counts.get(member.slack_user_id);
          // Absent means the sweep could not measure this member. Leave the previous reading in
          // place rather than overwriting it with a zero nobody observed.
          if (count === undefined) {
            continue;
          }
          activityChecked += 1;
          this.store.saveLabMember({
            ...member,
            slack_messages_7d: count,
            slack_activity_checked_at: now,
            updated_at: now,
          });
        }
        this.recordAudit({
          type: "lab_member.upserted",
          actor,
          details: { slack_activity_checked: activityChecked },
        });
      }
    }
    return {
      ok: true,
      status: 200,
      payload: { idsResolved, timezonesChecked, timezonesUpdated, activityChecked },
    };
  }

  // Reviewing cycles and their firing history, for the admin panel. Reads persisted
  // state only — refreshing it from OpenReview is the workflow's job, not a page load's.
  listOpenReviewStatus(): AdminBotServiceResponse<{
    cycles: AdminBotOpenReviewCycleRecord[];
    milestones: AdminBotOpenReviewMilestoneRecord[];
  }> {
    return {
      ok: true,
      status: 200,
      payload: {
        cycles: this.store.listOpenReviewCycles(),
        milestones: this.store.listOpenReviewMilestones(),
      },
    };
  }

  // Composes and immediately sends one `member_nudge.send` proposal per recipient (paper-flow
  // reminder or general announcement). Unlike every other outbound-message action type, this one
  // is auto-approved (see DEFAULT_ACTION_POLICIES) and executed inline instead of waiting in
  // Pending actions for a separate pi/lab_manager approval: creating it already requires a real
  // admin session (POST /nudges/send is gated the same way as /settings), so that
  // admin gate itself *is* the approval — a second review step would just be an invisible,
  // undiscoverable extra click for a tool only admins can reach in the first place. A member
  // missing the contact field the chosen channel needs, or whose send fails, is skipped with a
  // reason rather than failing the whole batch.
  /**
   * Record that a member has (or has not) finished one onboarding step.
   *
   * Onboarding used to be write-once: it was generated at first upsert and no
   * code path ever changed it, so every checklist stayed permanently unfinished
   * and could not drive anything.
   */
  setOnboardingStep(
    memberId: string,
    stepId: string,
    complete: boolean,
    actor: string,
  ): AdminBotServiceResponse<AdminBotLabMember> {
    const member = this.store.getLabMember(memberId);
    if (!member) {
      return serviceError(404, "member not found");
    }
    const onboarding = member.onboarding ?? buildInitialOnboarding();
    if (!findOnboardingStep(onboarding, stepId)) {
      return serviceError(400, `unknown onboarding step: ${stepId}`);
    }
    const stored: AdminBotLabMember = {
      ...member,
      onboarding: setOnboardingStepStatus(onboarding, stepId, complete),
      updated_at: new Date().toISOString(),
    };
    this.store.saveLabMember(stored);
    this.recordAudit({
      type: "onboarding.step_updated",
      actor,
      details: { member_id: memberId, step_id: stepId, complete },
    });
    return { ok: true, status: 200, payload: stored };
  }

  /**
   * Members who have not finished `stepId` yet.
   *
   * Alumni and external collaborators are excluded: the checklist is for people
   * currently working in the lab, and nudging someone who has left is worse than
   * not nudging at all.
   */
  /**
   * Records that an onboarding guide went out. Audited rather than stored as state: the email is
   * the artifact, and "who onboarded whom, when" is exactly the question the audit log answers.
   */
  recordOnboardingGuideSent(params: {
    actor: string;
    template_id: string;
    email: string;
    sent: boolean;
  }): void {
    this.recordAudit({
      type: "onboarding.guide_sent",
      actor: params.actor,
      details: {
        template_id: params.template_id,
        recipient: params.email,
        sent: params.sent,
      },
    });
  }

  /**
   * Records that the guide's send filed this person's DCS roster row, or failed to.
   *
   * The row is acted on by the department's sysadmin, who reports back through no channel this
   * service can read, so this is the only evidence on our side that the account was ever asked
   * for. It used to be written by the approval path; the trigger moved to the send, and the record
   * moved with it.
   *
   * `username` is recorded. The temporary password filed alongside it deliberately is not: the
   * audit log is read in the Control UI, exported, and quoted into support threads, and a
   * credential that lives in three places instead of two is a credential with three ways to leak.
   * The sheet and the member's inbox are the only copies.
   */
  recordDcsRosterRowAttempt(params: {
    actor: string;
    template_id: string;
    email: string;
    added: boolean;
    username?: string;
    error?: string;
  }): void {
    this.recordAudit({
      type: params.added ? "auth.dcs_roster_row_added" : "auth.dcs_roster_row_failed",
      actor: params.actor,
      details: {
        template_id: params.template_id,
        recipient: params.email,
        ...(params.username ? { dcs_username: params.username } : {}),
        ...(params.error ? { error: params.error } : {}),
      },
    });
  }

  listOnboardingStepPending(
    stepId: string,
  ): AdminBotServiceResponse<{ step_id: string; message: string; members: AdminBotLabMember[] }> {
    if (!onboardingStepIds().includes(stepId)) {
      return serviceError(400, `unknown onboarding step: ${stepId}`);
    }
    const members = this.store
      .listLabMembers()
      .filter(isActiveRosterMember)
      .filter((member) => !isOnboardingStepComplete(member.onboarding, stepId));
    // The composed nudge text rides along so the reaction-confirm poller
    // (scripts/adminbot_onboarding_confirm.py) re-nudges with exactly the words the service
    // itself would send, instead of keeping a second copy of the message.
    const message = buildOnboardingNudgeMessage(
      findOnboardingStep(buildInitialOnboarding(), stepId),
    );
    return { ok: true, status: 200, payload: { step_id: stepId, message, members } };
  }

  // Read-only, so it carries no privilege gate of its own at the route level (same shape as
  // listPaperNudges) -- it is what the daily reminder run and the Control UI dashboard both check
  // before deciding whether there is anything to warn about.
  /**
   * One-time backfill of the `notes` line convention into the fields that now own those facts.
   *
   * ui/src/ui/adminbot/data/member-notes.ts encoded seven profile fields as "Label: value" lines
   * inside the free-text notes column, with no server-side schema. Five of them duplicated real
   * contract fields, so the same fact lived in two places and whichever one a reader consulted
   * decided the answer -- which is why making any of them mandatory was unsafe.
   *
   * Deliberately conservative, because this rewrites stored member records:
   *   - a contract field that already holds something is never overwritten; the line is dropped
   *     as the duplicate it is,
   *   - a line whose label is not one of the seven is left in notes untouched,
   *   - notes keeps whatever prose remains, and is cleared only when nothing is left.
   * Re-running it is a no-op once the lines are gone, so a partial run is safe to repeat.
   */
  /**
   * Link the author lists of every paper that predates the picker.
   *
   * Without this, an old paper only becomes visible to its coauthors the next time somebody saves
   * it -- which for a finished paper is never. One pass fixes the back catalogue; after it, the
   * links are maintained by the card.
   *
   * `dryRun` is the default. The pass rewrites the author list of every paper in the lab, and
   * seeing what it would link before it links it is worth one extra call.
   */
  backfillPaperAuthorLinks(params: { actor: string; dryRun?: boolean }): AdminBotServiceResponse<{
    dry_run: boolean;
    papers_scanned: number;
    papers_updated: number;
    authors_linked: number;
    unresolved: Array<{ paper_id: string; name: string }>;
  }> {
    const dryRun = params.dryRun !== false;
    const roster = this.store.listLabMembers();
    const papers = this.store.listPapers();
    const now = new Date().toISOString();
    let papersUpdated = 0;
    let authorsLinked = 0;
    const unresolved: Array<{ paper_id: string; name: string }> = [];
    for (const paper of papers) {
      const links = buildAuthorLinks({
        ...(paper.author_links ? { links: paper.author_links } : {}),
        names: paper.authors,
        roster,
      });
      const before = JSON.stringify(paper.author_links ?? []);
      const linkedNow = links.filter((link) => link.member_id || link.email).length;
      const linkedBefore = (paper.author_links ?? []).filter(
        (link) => link.member_id || link.email,
      ).length;
      for (const link of links) {
        if (!link.member_id && !link.email) {
          unresolved.push({ paper_id: paper.id, name: link.name });
        }
      }
      if (before === JSON.stringify(links)) {
        continue;
      }
      papersUpdated += 1;
      authorsLinked += Math.max(0, linkedNow - linkedBefore);
      if (!dryRun) {
        this.store.savePaper({
          ...paper,
          author_links: links,
          authors: authorNamesFromLinks(links),
          updated_at: now,
        });
      }
    }
    if (!dryRun && papersUpdated > 0) {
      this.recordAudit({
        type: "paper_author_links.backfilled",
        actor: params.actor,
        details: { papers_updated: papersUpdated, authors_linked: authorsLinked },
      });
    }
    return {
      ok: true,
      status: 200,
      payload: {
        dry_run: dryRun,
        papers_scanned: papers.length,
        papers_updated: papersUpdated,
        authors_linked: authorsLinked,
        // Names the roster could not place: a person who left, an external nobody has recorded an
        // address for, or two members who share a name. Each one is a row somebody should open.
        unresolved,
      },
    };
  }

  /**
   * Put the lab's own people on the nudge list, once, and leave every decision already made alone.
   *
   * The allowlist starts empty, which is the only honest default for a list whose point is that
   * somebody chose each name -- but an empty list also means the lab's real members stop being
   * chased, so there has to be a first population and this is it. `full` is the criterion because
   * it is the one the spreadsheet already carries for "this person is in the lab", and it is the
   * distinction the 124 coauthors, acquaintances and blank rows fail.
   *
   * Only members whose flag has never been set are touched. That is what makes it safe to run
   * twice: an admin who removed somebody stays removed, because `false` is a decision and this
   * only fills in the absence of one. It never removes anybody -- taking somebody off the list is
   * an admin editing a record, not a sweep.
   */
  seedNudgeListFromMemberTypes(params: {
    actor: string;
    dryRun: boolean;
  }): AdminBotServiceResponse<{
    dry_run: boolean;
    members_scanned: number;
    members_added: number;
    added: string[];
    /** Written off the list because their access level has no portal to act on a nudge in. */
    members_silenced: number;
    silenced: string[];
    /** Already decided either way, so left as they are. Reported so the count is explicable. */
    already_decided: number;
    /** No member type on the roster, so the sheet cannot answer for them. Left for a human. */
    undecided: number;
  }> {
    const members = this.store.listLabMembers();
    const headProfessorId = this.resolveSettings().head_professor_member_id?.trim();
    const now = new Date().toISOString();
    const added: string[] = [];
    const silenced: string[] = [];
    let alreadyDecided = 0;
    let undecided = 0;
    for (const member of members) {
      if (member.receives_nudges !== undefined) {
        alreadyDecided += 1;
        continue;
      }
      // The head professor is written off the list rather than onto it, whatever the sheet says.
      // They are typed `full` like everyone else in the lab, so the member-type rule below would
      // opt them in -- and it did: the weekly paper-update sweep names every paper they coauthor,
      // which for a PI is every paper, so one Sunday pass produces a DM and a portal toast listing
      // the entire lab's output. Every nudge asks the recipient to go and do something about work
      // they owe, and the professor owes none of it; the escalation path runs towards them, not at
      // them. Stored as `false` rather than left absent so a later seeding run cannot re-add them.
      if (headProfessorId && member.id === headProfessorId) {
        silenced.push(member.id);
        if (!params.dryRun) {
          this.store.saveLabMember({ ...member, receives_nudges: false, updated_at: now });
        }
        continue;
      }
      // Off, explicitly, for anybody whose access level has no portal: every nudge AdminBot sends
      // asks somebody to go and do something in the Control UI, so mailing a person who cannot
      // sign in is asking for something they cannot give. Written as a stored `false` rather than
      // left absent because absent is "nobody has decided" -- and this is a decision, taken from
      // the access sheet, that no later import or seeding run should quietly reverse.
      // The whole rule lives in adminBotNudgeRosterDecision; this loop only applies it and counts.
      // Alumni are written off the list even though row 7 gives them a portal: the portal is for
      // reading their own record, not for being chased in. sendMemberNudge refuses them outright
      // regardless, so the stored `false` is the checkbox telling the truth rather than the
      // enforcement.
      const decision = adminBotNudgeRosterDecision(member);
      if (decision === undefined) {
        // The roster cannot answer: no member type, no batch, nothing disqualifying either. They
        // stay silent by default, and a human decides rather than this recording a guess.
        undecided += 1;
        continue;
      }
      if (decision) {
        added.push(member.id);
      } else {
        silenced.push(member.id);
      }
      if (!params.dryRun) {
        this.store.saveLabMember({ ...member, receives_nudges: decision, updated_at: now });
      }
    }
    if (!params.dryRun && (added.length > 0 || silenced.length > 0)) {
      this.recordAudit({
        type: "nudge_list.seeded",
        actor: params.actor,
        details: {
          members_added: added.length,
          member_ids: added,
          members_silenced: silenced.length,
          silenced_member_ids: silenced,
        },
      });
    }
    return {
      ok: true,
      status: 200,
      payload: {
        dry_run: params.dryRun,
        members_scanned: members.length,
        members_added: added.length,
        added,
        members_silenced: silenced.length,
        silenced,
        already_decided: alreadyDecided,
        undecided,
      },
    };
  }

  migrateMemberNotesToFields(actor: string): AdminBotServiceResponse<{
    membersScanned: number;
    membersUpdated: number;
    fieldsFilled: number;
  }> {
    // Label as written by buildMemberNotes -> the field that now owns it. `research interests`
    // lands on research_topics, which is a list, so it is split the way the roster stores it.
    const LINE_FIELDS: Array<[string, keyof AdminBotLabMember]> = [
      ["location", "location"],
      ["joined month", "joined_month"],
      ["research interests", "research_topics"],
      ["gmail for calendar", "calendar_email"],
      ["whatsapp", "whatsapp"],
      ["github", "github_url"],
      ["personal website", "personal_website"],
    ];
    const now = new Date().toISOString();
    let membersUpdated = 0;
    let fieldsFilled = 0;
    const members = this.store.listLabMembers();
    for (const member of members) {
      const notes = typeof member.notes === "string" ? member.notes : "";
      if (!notes.trim()) {
        continue;
      }
      const kept: string[] = [];
      const patch: Record<string, unknown> = {};
      let touched = false;
      for (const rawLine of notes.split("\n")) {
        const line = rawLine.trim();
        if (!line) {
          continue;
        }
        const [rawKey, ...rest] = line.split(":");
        const key = rawKey?.trim().toLowerCase() ?? "";
        const value = rest.join(":").trim();
        const match = LINE_FIELDS.find(([label]) => label === key);
        if (!match || !value) {
          kept.push(line);
          continue;
        }
        touched = true;
        const [, field] = match;
        const existing = member[field];
        const alreadySet = Array.isArray(existing)
          ? existing.filter(Boolean).length > 0
          : String(existing ?? "").trim() !== "";
        if (alreadySet) {
          // The field wins. The line was a duplicate of a fact already stored properly.
          continue;
        }
        patch[field] =
          field === "research_topics"
            ? value
                .split(",")
                .map((entry) => entry.trim())
                .filter(Boolean)
            : value;
        fieldsFilled += 1;
      }
      if (!touched) {
        continue;
      }
      const remaining = kept.join("\n").trim();
      const stored: AdminBotLabMember = { ...member, ...patch, updated_at: now };
      if (remaining) {
        stored.notes = remaining;
      } else {
        delete stored.notes;
      }
      this.store.saveLabMember(stored);
      membersUpdated += 1;
    }
    this.recordAudit({
      type: "lab_member.notes_migrated",
      actor,
      details: { members_scanned: members.length, members_updated: membersUpdated, fieldsFilled },
    });
    return {
      ok: true,
      status: 200,
      payload: { membersScanned: members.length, membersUpdated, fieldsFilled },
    };
  }

  listMembersWithIncompleteMandatoryFields(): AdminBotServiceResponse<{
    members: Array<{ id: string; name: string; missing_fields: string[] }>;
  }> {
    const members = this.store
      .listLabMembers()
      .filter(isActiveRosterMember)
      .map((member) => ({ member, missing: missingMandatoryProfileFields(member) }))
      .filter(({ missing }) => missing.length > 0)
      .map(({ member, missing }) => ({
        id: member.id,
        name: member.name,
        missing_fields: missing,
      }));
    return { ok: true, status: 200, payload: { members } };
  }

  /**
   * Every active member, and how far along their own record is.
   *
   * The lab-wide read behind the profile overview: who has filled their profile in, and who has
   * actually used the timeline tool to say when they are working. Both are things a member owns
   * and nobody else can do for them, which is why the answer is a list of names rather than a
   * number -- the follow-up is a conversation with a person.
   *
   * Admin-only at the route, unlike listMembersWithIncompleteMandatoryFields: that one answers
   * "is *my* profile complete" for the member's own dashboard, so it is open to anyone signed in.
   * This one is everybody's completeness at once, which is a governance read.
   *
   * Alumni and external collaborators are left out for the same reason the reminder pass leaves
   * them out: the fields are asked of people currently working here.
   */
  /**
   * Everybody's profile, completeness *and* adoption.
   *
   * The two are different questions and the page needs both. Completeness ("12 of 12 fields") says
   * whether the lab has the data; adoption ("3 of 12, and they have never signed in") says whether
   * the member has ever been here. The roster was bulk-imported, so most rows score full marks on
   * the first and nothing on the second -- which is the list to chase.
   */
  listMemberProfileOverview(): AdminBotServiceResponse<{
    members: AdminBotMemberProfileOverviewRow[];
    mandatory_field_count: number;
    adoption: ReturnType<typeof adoptionSummary>;
  }> {
    const remindedAt = this.lastMandatoryFieldsReminderByMember();
    // Read once for the whole page rather than per member: all of these are full-table reads, and
    // doing them inside the map turns a 77-member roster into hundreds of queries.
    const papers = this.store.listPapers();
    const weeklyUpdates = this.store.listPaperWeeklyUpdates();
    const activity = this.memberActivityCounts();
    const roster = this.store.listLabMembers();
    const active = roster.filter(isActiveRosterMember);
    const ownedPaperIds = paperIdsByOwner(active, papers, rosterNameCounts(roster));
    const members = active
      .map((member) => {
        const missing = missingMandatoryProfileFields(member);
        const timeline = countTimelineEntries(member);
        const reminded = remindedAt.get(member.id);
        const selfEdited = lastSelfEditAt(member);
        return {
          id: member.id,
          name: member.name,
          ...(member.status ? { status: member.status } : {}),
          ...(member.member_type ? { member_type: member.member_type } : {}),
          privilege_level: member.privilege_level,
          missing_fields: missing,
          filled_field_count: MANDATORY_PROFILE_FIELDS.length - missing.length,
          // The adoption half of the same row: filled is "is there a value", this is "did the
          // person it is about put it there".
          self_filled_field_count: selfFilledFieldCount(member, MANDATORY_PROFILE_FIELDS),
          projects: projectAdoption({
            memberId: member.id,
            paperIds: ownedPaperIds.get(member.id) ?? [],
            updates: weeklyUpdates,
          }),
          timeline,
          activity: activity.get(member.id) ?? EMPTY_ACTIVITY,
          // The audit trail wins when it has something: `last_login_at` is a single field that a
          // bulk write can erase, and on this roster it has been. Falling back to it keeps rows
          // correct for anyone whose sign-in predates the retention window.
          ...((activity.get(member.id)?.last_login_at ?? member.last_login_at)
            ? {
                last_login_at: (activity.get(member.id)?.last_login_at ??
                  member.last_login_at) as string,
              }
            : {}),
          updated_at: member.updated_at,
          ...(selfEdited ? { last_self_edit_at: selfEdited } : {}),
          ...(member.last_cli_at ? { last_cli_at: member.last_cli_at } : {}),
          engagement: adminBotMemberEngagement(member, {
            lastLoginAt: activity.get(member.id)?.last_login_at ?? member.last_login_at,
            lastSelfEditAt: selfEdited,
          }),
          ...(reminded ? { last_reminded_at: new Date(reminded).toISOString() } : {}),
        };
      })
      .toSorted(byProfileProgress);
    return {
      ok: true,
      status: 200,
      payload: {
        members,
        mandatory_field_count: MANDATORY_PROFILE_FIELDS.length,
        adoption: adoptionSummary(members, MANDATORY_PROFILE_FIELDS.length),
      },
    };
  }

  /**
   * One pass over the audit trail, bucketed by member.
   *
   * The audit log is the only place that records a member *doing* something, and it records the
   * actor by id, so this is a group-by rather than a per-member query. It is also the only source
   * that has depth today: the dedicated login and update-event tables are the permanent record
   * going forward, but they start empty, and a page that showed zeros for a lab that has been
   * signing in for a month would be worse than one that showed a floor and said so.
   *
   * `lab_member.upserted` is bucketed by whoever *made* the change, which is what the event now
   * records: an admin correcting somebody else's record counts as an edit by that admin and does
   * not appear on the subject's row at all. Rows written before that fix still carry the subject
   * as the actor, so history reads as it always did -- the correction applies going forward, and
   * the self_filled_field_count column next to this one stays the number to trust when the two
   * disagree.
   */
  private memberActivityCounts(): Map<
    string,
    AdminBotMemberActivityCounts & { last_login_at?: string }
  > {
    const counts = new Map<string, AdminBotMemberActivityCounts & { last_login_at?: string }>();
    const bulkSeconds = this.bulkMemberWriteSeconds();
    const bucket = (actor: string) => {
      const existing = counts.get(actor);
      if (existing) {
        return existing;
      }
      const created = { logins: 0, profile_edits: 0, paper_updates: 0 };
      counts.set(actor, created);
      return created;
    };
    for (const event of this.store.listAuditEvents()) {
      const actor = event.actor;
      if (!actor) {
        continue;
      }
      let row: (AdminBotMemberActivityCounts & { last_login_at?: string }) | undefined;
      if (event.type === "auth.login_succeeded") {
        row = bucket(actor);
        row.logins += 1;
        if (!row.last_login_at || event.timestamp > row.last_login_at) {
          row.last_login_at = event.timestamp;
        }
      } else if (event.type === "lab_member.upserted") {
        // An importer writing the whole roster is not 77 people editing their profiles. Without
        // this every member carries five or six phantom edits from the spreadsheet syncs, which is
        // precisely the "complete on paper, adopted by nobody" illusion this column exists to
        // break.
        if (bulkSeconds.has(event.timestamp.slice(0, 19))) {
          continue;
        }
        row = bucket(actor);
        row.profile_edits += 1;
      } else if (event.type === "paper_slot.updated" || event.type === "paper.upserted") {
        row = bucket(actor);
        row.paper_updates += 1;
      }
      if (row && (!row.last_active_at || event.timestamp > row.last_active_at)) {
        row.last_active_at = event.timestamp;
      }
    }
    return counts;
  }

  /**
   * Seconds in which so many different members were written that it can only have been one pass.
   *
   * A threshold rather than a flag on the event, because nothing in the stored audit row says
   * "this was an import" -- the writer is long gone by the time this reads it. Five distinct
   * members inside the same second is not five people typing; the largest real burst is one admin
   * correcting a handful of records, and that stays well under it.
   */
  private bulkMemberWriteSeconds(): Set<string> {
    const subjectsBySecond = new Map<string, Set<string>>();
    for (const event of this.store.listAuditEvents()) {
      if (event.type !== "lab_member.upserted") {
        continue;
      }
      // Distinct *subjects*, not distinct actors. The two were interchangeable while the event
      // stamped the subject as its actor; now that an admin's own id goes in `actor`, counting
      // actors would read one admin's burst of corrections as a single writer and, worse, would
      // stop recognising an import that ever grows an actor of its own. `details.member_id` is
      // only on rows written since that change, so fall back to the actor for older ones.
      const subject =
        typeof event.details?.member_id === "string" ? event.details.member_id : event.actor;
      if (!subject) {
        continue;
      }
      const second = event.timestamp.slice(0, 19);
      const subjects = subjectsBySecond.get(second) ?? new Set<string>();
      subjects.add(subject);
      subjectsBySecond.set(second, subjects);
    }
    const bulk = new Set<string>();
    for (const [second, subjects] of subjectsBySecond) {
      if (subjects.size >= BULK_MEMBER_WRITE_THRESHOLD) {
        bulk.add(second);
      }
    }
    return bulk;
  }

  /**
   * Slack-nudge every member whose profile is missing a required field. Meant to run once a day
   * from cron (scripts/adminbot-mandatory-fields-cron.sh), not from a click: the message is fixed
   * and the recipient list is entirely server-computed from roster state, so there is no
   * admin-or-agent-controlled content or targeting for the usual "requires a genuine admin
   * session" gate to protect against (see requirePrivileged vs requireMemberPrivileged in
   * api/server.ts, and the identical reasoning already applied to /openreview/cycle/run).
   *
   * Delivery still goes through sendMemberNudge, so this is still propose -> auto-execute ->
   * audit, exactly like every other member_nudge.send -- it just computes its own recipients
   * instead of taking them from a request body.
   */
  async sendMandatoryFieldsReminders(
    actor: string,
    options: {
      /**
       * Which gap to chase. `both` is the default and the reason this parameter exists: the sweep
       * used to chase only missing profile fields, so a full member with a complete profile who
       * had never opened the timeline tool was never asked -- which is most of the people the
       * Profile Overview page was built to find.
       */
      include?: AdminBotProfileReminderScope;
      /** Narrows to people an admin picked out of the page. Only ever subtracts. */
      recipientIds?: string[];
      /** The sweep's clock, for both its own cadence and the shared long-term cycle. */
      nowIso?: string;
    } = {},
  ): Promise<AdminBotServiceResponse<AdminBotMemberNudgeResult>> {
    const include = options.include ?? "both";
    const now = options.nowIso ? new Date(options.nowIso) : new Date();
    const nowIso = now.toISOString();
    const chosen = options.recipientIds?.length ? new Set(options.recipientIds) : undefined;
    // Take back what is already settled before deciding who to chase. A member can close their gap
    // without touching their own profile page -- an admin fills in a field, a trip lands on the
    // timeline -- and the reminder they were sent last week is still sitting unread until somebody
    // says otherwise. See retractSettledProfileNudges.
    for (const member of this.store.listLabMembers()) {
      this.retractSettledProfileNudges(member.id);
    }
    const attention = this.membersNeedingProfileAttention().filter((row) => {
      if (chosen && !chosen.has(row.id)) {
        return false;
      }
      const wantsProfile = include !== "timeline" && row.missing_fields.length > 0;
      const wantsTimeline = include !== "profile" && row.timeline_short;
      return wantsProfile || wantsTimeline;
    });
    // Who was reminded recently, so the cadence is a property of the product rather than of
    // whatever schedule happens to invoke the cron script. A misconfigured crontab, a manual run,
    // or two hosts running the same job cannot turn this into a daily nag.
    const remindedAt = this.lastMandatoryFieldsReminderByMember();
    const cutoff = now.getTime() - MANDATORY_FIELDS_REMINDER_INTERVAL_MS;
    const cadenceDue = attention.filter((row) => (remindedAt.get(row.id) ?? 0) <= cutoff);
    // The shared long-term gate, for the timer only. Members an admin picked out of the page by
    // hand are sent to as asked: that is a person's decision about these people today, which the
    // cycle exists to approximate when nobody is deciding. They are still stamped below, so the
    // sweeps back off afterwards.
    const policy = this.engagementPolicy();
    const ledger = this.nudgeLedgerIndex();
    const gateSkipped: AdminBotMemberNudgeResult["skipped"] = [];
    // With the policy off (engagementEnforced), nobody is held: the timer sends what it always did.
    const due =
      chosen || !this.engagementEnforced()
        ? cadenceDue
        : cadenceDue.filter((row) => {
            const member = this.store.getLabMember(row.id);
            if (!member) {
              return false;
            }
            const gate = this.longTermReminderGate(member, "profile_fields", {
              policy,
              ledger,
              now,
            });
            if (gate.allowed) {
              return true;
            }
            // "Off" is the policy working, not something to report every morning.
            if (gate.reason !== "off") {
              gateSkipped.push({ member_id: row.id, reason: longTermReminderSkipReason(gate) });
            }
            return false;
          });
    if (due.length === 0) {
      return { ok: true, status: 200, payload: { created: [], skipped: gateSkipped } };
    }
    // Grouped by the message they get rather than sent one request per person: everybody in a group
    // is owed exactly the same sentence, so they can share one send. The key is the gap itself now
    // that the text names it -- people missing the same fields still batch, and nobody is told about
    // a field somebody else is missing. A member missing both halves is told both in one message;
    // two separate nudges about the same page reads as a system that does not know what it already
    // sent.
    const groups = new Map<
      string,
      { missingFields: string[]; timelineEntries?: number; ids: string[] }
    >();
    for (const row of due) {
      const missingFields = include !== "timeline" ? row.missing_fields : [];
      const timeline = include !== "profile" && row.timeline_short;
      const timelineEntries = timeline ? row.timeline_entries : undefined;
      const key = `${missingFields.join(",")}|${timelineEntries ?? "complete"}`;
      const group = groups.get(key) ?? { missingFields, timelineEntries, ids: [] };
      group.ids.push(row.id);
      groups.set(key, group);
    }
    const created: AdminBotMemberNudgeResult["created"] = [];
    const skipped: AdminBotMemberNudgeResult["skipped"] = [...gateSkipped];
    const notified: string[] = [];
    for (const { missingFields, timelineEntries, ids: recipients } of groups.values()) {
      const needsProfile = missingFields.length > 0;
      const result = await this.sendMemberNudge(
        {
          channel: "slack",
          recipient_member_ids: recipients,
          message: buildProfileReminderMessage({ missingFields, timelineEntries }),
          kind: "profile",
          title: needsProfile
            ? missingFields.length === 1
              ? "Your profile is missing a required field"
              : "Your profile is missing required fields"
            : "Your profile is complete — add your term timeline",
          tab: needsProfile ? "profile" : "adminbotTimeAvailability",
          // Important: both halves are things only the member can do, and everything downstream --
          // scheduling, travel, the calendar's timezones -- is planned from them.
          important: true,
        },
        actor,
      );
      if (!result.ok) {
        for (const id of recipients) {
          skipped.push({ member_id: id, reason: result.error.message });
        }
        continue;
      }
      created.push(...result.payload.created);
      skipped.push(...result.payload.skipped);
      // Stamp only the members a nudge was actually created for. Someone sendMemberNudge skipped
      // (no Slack id on file, say) has not been reminded, and must not wait three days to be
      // considered again.
      notified.push(
        ...recipients.filter((id) => !result.payload.skipped.some((skip) => skip.member_id === id)),
      );
    }
    if (notified.length > 0) {
      this.stampNudgeLedger(notified.map(longTermReminderStamp), nowIso);
      this.recordAudit({
        type: "mandatory_fields.reminded",
        actor,
        details: { member_ids: notified, include },
      });
    }
    return { ok: true, status: 200, payload: { created, skipped } };
  }

  /**
   * Everyone with a gap only they can close, and which gap it is.
   *
   * Two different questions in one walk, because they are chased in one message. The profile half
   * is asked of every active member; the timeline half only of full members (see
   * isAdminBotFullMember) -- a term plan is a thing the lab asks of its own people, and asking a
   * coauthor at another university when they are working is both useless and slightly rude.
   */
  membersNeedingProfileAttention(): Array<{
    id: string;
    name: string;
    missing_fields: string[];
    timeline_short: boolean;
    timeline_entries: number;
  }> {
    return this.store
      .listLabMembers()
      .filter(isActiveRosterMember)
      .map((member) => {
        const timelineEntries = countTimelineEntries(member).total;
        return {
          id: member.id,
          name: member.name,
          missing_fields: missingMandatoryProfileFields(member),
          timeline_short:
            isAdminBotFullMember(member) && timelineEntries < adminBotTimelineEntryTarget,
          timeline_entries: timelineEntries,
        };
      })
      .filter((row) => row.missing_fields.length > 0 || row.timeline_short);
  }

  /**
   * Alumni whose Slack Connect invitation is now due, and who has not had one.
   *
   * Due-ness is read off the welcome's own audit row rather than a queue table: the welcome already
   * writes `onboarding.guide_sent`, so the date it went out is recorded, and a second store to keep
   * in step with it would only be a way for the two to disagree. The ledger records the invitation
   * once it goes, which is what stops a nightly sweep minting a fresh Connect link every night for
   * somebody who already has one.
   *
   * Matched on the recipient address the welcome was actually sent to, including the alternates on
   * a member's record: alumni are mailed at whichever address they still read, which is routinely
   * not the institutional one their record is keyed by.
   */
  dueAlumniSlackInvites(options: { nowIso?: string } = {}): Array<{
    member_id: string;
    name: string;
    email: string;
    welcomed_at: string;
  }> {
    const now = options.nowIso ? new Date(options.nowIso) : new Date();
    const cutoff = now.getTime() - adminBotAlumniSlackInviteDelayDays * 24 * 60 * 60 * 1000;
    const byAddress = new Map<string, AdminBotLabMember>();
    for (const member of this.store.listLabMembers()) {
      for (const address of [member.email, member.correspondence_email, member.calendar_email]) {
        const key = address?.trim().toLowerCase();
        if (key) {
          byAddress.set(key, member);
        }
      }
    }
    const ledger = this.nudgeLedgerIndex();
    const due = new Map<
      string,
      { member_id: string; name: string; email: string; welcomed_at: string }
    >();
    for (const event of this.store.listAuditEvents()) {
      if (event.type !== "onboarding.guide_sent") {
        continue;
      }
      const details = event.details as
        | { template_id?: unknown; recipient?: unknown; sent?: unknown }
        | undefined;
      if (
        !details ||
        details.template_id !== ADMINBOT_ALUMNI_TEMPLATE_ID ||
        details.sent !== true ||
        typeof details.recipient !== "string"
      ) {
        continue;
      }
      const welcomedAt = Date.parse(event.timestamp);
      if (!Number.isFinite(welcomedAt) || welcomedAt > cutoff) {
        continue;
      }
      const member = byAddress.get(details.recipient.trim().toLowerCase());
      // A welcome to somebody the roster cannot name is left alone rather than guessed at: the
      // invitation needs a member to file the ledger against, and inventing one is worse than an
      // admin sending it by hand.
      if (!member || adminBotIsAlumniMember(member) === false) {
        continue;
      }
      if (this.hasNudgeBeenSaid(ledger, "alumni_slack_invite", member.id)) {
        continue;
      }
      // Oldest welcome wins when somebody was mailed twice: the delay is measured from the first
      // time they heard from us, not the most recent correction.
      const existing = due.get(member.id);
      if (!existing || Date.parse(existing.welcomed_at) > welcomedAt) {
        due.set(member.id, {
          member_id: member.id,
          name: member.name,
          email: details.recipient.trim(),
          welcomed_at: event.timestamp,
        });
      }
    }
    return [...due.values()].toSorted((left, right) =>
      left.welcomed_at.localeCompare(right.welcomed_at),
    );
  }

  /** The sweep's own row, so a run that sent nothing is still distinguishable from one that never ran. */
  recordAlumniSlackInviteSweep(params: { actor: string; sent: number; skipped: number }): void {
    this.recordAudit({
      type: "alumni_slack_invites.swept",
      actor: params.actor,
      details: {
        after_days: adminBotAlumniSlackInviteDelayDays,
        sent: params.sent,
        skipped: params.skipped,
      },
    });
  }

  /** Record that an alumnus has had their Slack Connect invitation, so no later sweep re-sends it. */
  markAlumniSlackInviteSent(memberId: string, nowIso?: string): void {
    this.markNudgeSaid(
      "alumni_slack_invite",
      memberId,
      memberId,
      nowIso ?? new Date().toISOString(),
    );
  }

  /** Epoch millis of the last mandatory-fields reminder each member received. */
  private lastMandatoryFieldsReminderByMember(): Map<string, number> {
    const latest = new Map<string, number>();
    for (const event of this.store.listAuditEvents()) {
      if (event.type !== "mandatory_fields.reminded") {
        continue;
      }
      const ids = (event.details as { member_ids?: unknown } | undefined)?.member_ids;
      if (!Array.isArray(ids)) {
        continue;
      }
      const at = Date.parse(event.timestamp);
      if (Number.isNaN(at)) {
        continue;
      }
      for (const id of ids) {
        if (typeof id === "string" && at > (latest.get(id) ?? 0)) {
          latest.set(id, at);
        }
      }
    }
    return latest;
  }

  // Reviews Slack profile photos for active lab members and nudges non-compliant members with the
  // fixed guideline copy. Assessment can come from an injected AI reviewer or a deterministic
  // fallback when no reviewer is configured.
  //
  // `mode` is the campaign's `{dry_run, confirm}` (campaignModeFromBody), a dry run unless the
  // caller says otherwise: the review itself always runs and stores each assessment, but a dry run
  // only previews who would be messaged, and a real run needs `confirm` equal to that count, like
  // every other campaign. The payload is the campaign result, plus the review's own counts.
  async runProfilePhotoReviewAndReminders(
    actor: string,
    mode: AdminBotNudgeCampaignMode = { dry_run: true },
  ): Promise<
    AdminBotServiceResponse<
      AdminBotNudgeCampaignResult & {
        reviewed: number;
        non_compliant: number;
        nudges_created: number;
        nudges_skipped: number;
      }
    >
  > {
    const members = this.store
      .listLabMembers()
      .filter(
        (member) =>
          member.status === "active" ||
          member.status === "part_time" ||
          member.status === "on_leave",
      );
    const now = new Date().toISOString();
    let reviewed = 0;
    const nonCompliantMemberIds: string[] = [];
    for (const member of members) {
      const assessment = await this.assessMemberProfilePhoto(member, now);
      const review = {
        ...(member.profile_photo_review ?? {}),
        assessment,
      };
      this.store.saveLabMember({
        ...member,
        profile_photo_review: review,
        updated_at: now,
      });
      reviewed += 1;
      if (!assessment.compliant) {
        nonCompliantMemberIds.push(member.id);
      }
    }
    // Through the campaign module (workflows/nudges/campaign.ts): no cooldown, and members without
    // a Slack ID still passed to the send so they get the portal notification.
    const nudge = await this.runNudgeCampaign(
      profilePhotoCampaign({
        nonCompliantMemberIds: new Set(nonCompliantMemberIds),
        message: buildProfilePhotoGuidelineMessage(),
      }),
      { dry_run: mode.dry_run, ...(mode.confirm !== undefined ? { confirm: mode.confirm } : {}) },
      actor,
      members,
    );
    this.recordAudit({
      type: "profile_photo.reviewed",
      actor,
      details: { reviewed, non_compliant: nonCompliantMemberIds.length, dry_run: mode.dry_run },
    });
    if (isCampaignRefusal(nudge)) {
      return { ok: false, status: 409, error: { message: nudge.message } };
    }
    const nudgesCreated = nudge.sent ?? 0;
    const nudgesSkipped = nudge.dry_run
      ? 0
      : Object.values(nudge.skipped).reduce((sum, n) => sum + n, 0) -
        (nudge.skipped.compliant ?? 0) +
        (nudge.failed?.length ?? 0);
    if (!nudge.dry_run) {
      const nudgeSet = new Set(nonCompliantMemberIds);
      for (const member of members) {
        if (!nudgeSet.has(member.id)) {
          continue;
        }
        const latest = this.store.getLabMember(member.id);
        if (!latest) {
          continue;
        }
        this.store.saveLabMember({
          ...latest,
          profile_photo_review: {
            ...(latest.profile_photo_review ?? {}),
            last_guideline_dm_at: now,
          },
          updated_at: now,
        });
      }
      if (nonCompliantMemberIds.length > 0) {
        this.recordAudit({
          type: "profile_photo.guideline_nudged",
          actor,
          details: {
            targeted: nonCompliantMemberIds.length,
            created: nudgesCreated,
            skipped: nudgesSkipped,
          },
        });
      }
    }
    return {
      ok: true,
      status: 200,
      payload: {
        ...nudge,
        reviewed,
        non_compliant: nonCompliantMemberIds.length,
        nudges_created: nudgesCreated,
        nudges_skipped: nudgesSkipped,
      },
    };
  }

  // Generates one AI-polished variant of the signed-in member's current Slack profile photo.
  async polishOwnProfilePhoto(memberId: string): Promise<
    AdminBotServiceResponse<{
      variant: AdminBotProfilePhotoPolishVariant;
      variants: AdminBotProfilePhotoPolishVariant[];
      assessment?: AdminBotProfilePhotoAssessment;
    }>
  > {
    const member = this.store.getLabMember(memberId);
    if (!member) {
      return serviceError(404, "member not found");
    }
    if (!member.slack_user_id) {
      return serviceError(400, "member has no slack_user_id");
    }
    if (!this.options.polishSlackProfilePhoto) {
      return serviceError(503, "profile photo polishing is not configured");
    }
    const existingVariants = member.profile_photo_review?.variants ?? [];
    const polished = await this.options.polishSlackProfilePhoto({
      slackUserId: member.slack_user_id,
      instructions: PROFILE_PHOTO_RULES_TEXT,
      iteration: existingVariants.length + 1,
    });
    const now = new Date().toISOString();
    const variant: AdminBotProfilePhotoPolishVariant = {
      id: `photo_${randomUUID()}`,
      image_data_url: polished.image_data_url,
      created_at: now,
      ...(polished.note ? { note: polished.note } : {}),
    };
    const variants = [...existingVariants, variant];
    const review = {
      ...(member.profile_photo_review ?? {}),
      variants,
    };
    this.store.saveLabMember({
      ...member,
      profile_photo_review: review,
      updated_at: now,
    });
    this.recordAudit({
      type: "profile_photo.polished",
      actor: memberId,
      details: { member_id: memberId, variant_id: variant.id, variants: variants.length },
    });
    return {
      ok: true,
      status: 200,
      payload: { variant, variants, assessment: review.assessment },
    };
  }

  // Applies one previously-generated polished photo to the signed-in member's Slack profile.
  async applyOwnPolishedProfilePhoto(
    memberId: string,
    variantId: string,
  ): Promise<
    AdminBotServiceResponse<{
      variant_id: string;
      action_id: string;
    }>
  > {
    const member = this.store.getLabMember(memberId);
    if (!member) {
      return serviceError(404, "member not found");
    }
    if (!member.slack_user_id) {
      return serviceError(400, "member has no slack_user_id");
    }
    const variants = member.profile_photo_review?.variants ?? [];
    const variant = variants.find((entry) => entry.id === variantId);
    if (!variant) {
      return serviceError(404, "profile photo variant not found");
    }
    const created = this.createProposal({
      type: "slack.profile_photo_update",
      summary: `Update Slack profile photo for ${member.name}`,
      target: {
        service: "slack",
        channel: "slack",
        target: member.slack_user_id,
        recipientMemberId: member.id,
      },
      proposed_payload: {
        channel: "slack",
        tool: "profile",
        action: "set_photo",
        target: member.slack_user_id,
        image_data_url: variant.image_data_url,
      },
      undo_plan: "Reapply the previous profile photo manually in Slack.",
    });
    if (!created.ok) {
      return created;
    }
    const executed = await this.execute(created.payload.id, { dry_run: false });
    if (!executed.ok) {
      return executed;
    }
    const now = new Date().toISOString();
    this.store.saveLabMember({
      ...member,
      profile_photo_review: {
        ...(member.profile_photo_review ?? {}),
        variants,
        selected_variant_id: variant.id,
      },
      avatar_url: variant.image_data_url,
      updated_at: now,
    });
    this.recordAudit({
      type: "profile_photo.applied",
      actor: memberId,
      details: { member_id: memberId, variant_id: variant.id, action_id: created.payload.id },
    });
    return {
      ok: true,
      status: 200,
      payload: { variant_id: variant.id, action_id: created.payload.id },
    };
  }

  /**
   * Nudge everyone who has not finished `stepId`.
   *
   * Membership is roster state, not something observed: LinkedIn exposes no API
   * that can tell you whether a given person follows or works at an
   * organization, so "has this member joined" can only ever be what they or an
   * admin recorded via setOnboardingStep.
   *
   * Delivery reuses sendMemberNudge, so each recipient still becomes its own
   * approve-then-execute proposal with its own audit row.
   */
  async nudgeOnboardingStep(
    request: { step_id: string; channel: AdminBotMemberNudgeChannel; message?: string },
    actor: string,
  ): Promise<AdminBotServiceResponse<AdminBotMemberNudgeResult>> {
    const pending = this.listOnboardingStepPending(request.step_id);
    if (!pending.ok) {
      return pending;
    }
    const recipients = pending.payload.members.map((member) => member.id);
    if (recipients.length === 0) {
      return { ok: true, status: 200, payload: { created: [], skipped: [] } };
    }
    const step = findOnboardingStep(buildInitialOnboarding(), request.step_id);
    return await this.sendMemberNudge(
      {
        channel: request.channel,
        recipient_member_ids: recipients,
        message: request.message?.trim() || pending.payload.message,
        ...(request.channel === "email"
          ? { subject: `Reminder: ${step?.label ?? "an onboarding step"}` }
          : {}),
      },
      actor,
    );
  }

  async sendMemberNudge(
    request: AdminBotMemberNudgeRequest,
    actor: string,
    options: {
      /** `false` when the message already carries its own link (a nudge campaign's deep link). */
      appendPortalLink?: boolean;
      /**
       * Skip the portal notification when the member already has an open one with the same kind,
       * title and body. For sweeps that retry a failed send on every pass: the ledger only counts
       * mail that went out, so with broken mail credentials each pass would otherwise file another
       * identical card.
       */
      dedupePortalNotification?: boolean;
      /** Reach alumni among the named recipients. POST /nudges/send sets it from `admin_override`. */
      allowAlumni?: boolean;
      /**
       * Reach named recipients who are off the nudge list. Set only by POST /nudges/send's
       * `admin_override`, an admin's deliberate send; see the loop below.
       */
      ignoreNudgeList?: boolean;
      /**
       * Fall back to an alumnus's Calendar email when no outreach address is on file. Only the
       * engagement sweep's alumni check-in sets it; see adminBotAlumniOutreachEmail.
       */
      alumniCalendarFallback?: boolean;
      /**
       * The nudge asks about one thing a ✅ / ⏳ / 🚫 reaction can answer: the Slack copy ends with
       * the legend, and the send is marked so the reaction pass reads it
       * (service.slack-reactions.ts). Email copies are unchanged; they take a one-word reply.
       */
      askReactions?: boolean;
      /** The link under the message, in place of the portal root (a paper nudge's paper page). */
      link?: NudgeLink;
    } = {},
  ): Promise<AdminBotServiceResponse<AdminBotMemberNudgeResult>> {
    // AdminBot signs every nudge; the admin who triggered it is in the audit row, not the message.
    // nudge-format.ts says why, and strips a sign-off or self-introduction by that admin.
    const sender = this.store.getLabMember(actor);
    const cleaned = cleanNudgeMessage(
      request.message,
      sender ? [sender.name, sender.preferred_name ?? ""].filter(Boolean) : [],
    );
    const message = request.message.trim() ? cleaned.message : "";
    if (!message) {
      return serviceError(400, "message is required");
    }
    if (request.recipient_member_ids.length === 0) {
      return serviceError(400, "recipient_member_ids must not be empty");
    }
    if (request.channel === "email" && !request.subject?.trim()) {
      return serviceError(400, "subject is required for the email channel");
    }
    const created: AdminBotStoredProposal[] = [];
    const skipped: AdminBotMemberNudgeSkip[] = [];
    const portalNotified: string[] = [];
    const deliveries: AdminBotMemberNudgeDelivery[] = [];
    const nowIso = new Date().toISOString();
    const headProfessorMemberId = this.resolveSettings().head_professor_member_id?.trim();
    // Every nudge asks the member to go and do something in the portal, and until now none of them
    // said where the portal is. A member who has not bookmarked it -- which is most of them, most
    // of the time -- got "open your profile page in the Control UI" and no way to act on it without
    // asking somebody for the address. Appended once, here, rather than written into fifteen
    // different message builders: this is the one funnel they all pass through.
    //
    // On the outbound copy only. The stored notification is read *inside* the portal, where a link
    // telling the reader where they already are is noise.
    const link =
      options.appendPortalLink === false
        ? undefined
        : (options.link ?? { url: resolveAdminBotControlUiUrl(), label: "Open AdminBot" });
    const heading = request.title?.trim() || request.subject?.trim();
    const rendered = { ...(heading ? { title: heading } : {}), message, ...(link ? { link } : {}) };
    const outboundMessage = renderSlackNudge(rendered);
    const outboundEmail = renderEmailNudge(rendered);
    for (const memberId of request.recipient_member_ids) {
      const member = this.store.getLabMember(memberId);
      if (!member) {
        skipped.push({ member_id: memberId, reason: "member not found" });
        continue;
      }
      // The allowlist, checked here because here is the only place every nudge passes: fifteen
      // sweeps, the escalation pass and the admin's own hand-written nudge all funnel through this
      // loop. Gating it in the sweeps instead would mean the next sweep somebody writes is a new
      // way to mail a stranger.
      //
      // Ahead of the notification write on purpose. Somebody the lab has decided not to contact
      // does not get a portal notification about it either -- that is still AdminBot addressing
      // them, and it is what the dashboard would nag them with on their next sign-in.
      // Alumni first, and ahead of the list rather than through it: somebody who has left is not
      // chased, and that has been a rule of this system rather than a per-person choice since long
      // before there was a list. The allowlist must not become a way to undo it by ticking a box --
      // an admin who wants to reach an alumnus has their address, and this is not that path.
      //
      // Two callers are excepted, both through arguments on this call that no request body maps
      // onto directly. An admin override: POST /nudges/send with `admin_override`, from an admin who
      // named these recipients by hand, sets `allowAlumni` and `ignoreNudgeList`, which skip this
      // check and the nudge list below. Both exist so a *sweep* cannot reach somebody the lab has
      // stopped chasing, and an admin choosing to write to them is not a sweep. It is per send,
      // never stored, so nothing about the member changes and the next sweep skips them again. The
      // head professor and a "stop" on an optional nudge are not covered: those are not the lab's
      // call about the member.
      //
      // And the engagement sweep, acting on the alumni row of the lab's own policy
      // (contracts/engagement.ts): it sets `allowAlumni` alone, so the nudge list and the head
      // professor still apply to that check-in.
      if (adminBotIsAlumniMember(member) && options.allowAlumni !== true) {
        skipped.push({ member_id: memberId, reason: "member is alumni" });
        continue;
      }
      // The head professor, ahead of the allowlist for the same reason alumni are. `receives_nudges`
      // is a per-person choice an admin makes, but "AdminBot does not chase the PI" is a property of
      // the system: the escalation path runs towards them, so a sweep that DMs them is the lab
      // nagging the person the nagging is supposed to reach. It was a per-person choice for exactly
      // one release, and seedNudgeListFromMemberTypes promptly ticked the box -- the professor is
      // typed `full` like everybody else -- which put the entire lab's paper list in their Slack
      // and a toast on their dashboard. Enforced here rather than trusted to the stored flag so no
      // future import, seeding run or hand edit can turn it back on by accident.
      if (headProfessorMemberId && member.id === headProfessorMemberId) {
        skipped.push({ member_id: memberId, reason: "member is the head professor" });
        continue;
      }
      if (!adminBotReceivesNudges(member) && options.ignoreNudgeList !== true) {
        skipped.push({ member_id: memberId, reason: "member is not on the nudge list" });
        continue;
      }
      // The member's own "stop" (workflows/members/slack-stop.ts) covers the nice-to-haves only.
      if (request.optional && member.slack_stop_at) {
        skipped.push({ member_id: memberId, reason: "member replied stop" });
        continue;
      }
      // Filed before the send, and kept whatever the send does. Slack is where the lab talks, but
      // it is also where a message scrolls away, a DM goes to a muted app, or an outage eats the
      // whole batch -- and a member with no linked Slack account is skipped below and would
      // otherwise never be told at all. The notification is the copy the lab can still point at,
      // and it is what the portal and the dashboard warning both read.
      const notificationKind = request.kind ?? "nudge";
      const notificationTitle =
        request.title?.trim() || request.subject?.trim() || "AdminBot needs something";
      const alreadyFiled =
        options.dedupePortalNotification === true &&
        this.store
          .listMemberNotifications(member.id)
          .some(
            (existing) =>
              !existing.resolved_at &&
              existing.kind === notificationKind &&
              existing.title === notificationTitle &&
              existing.body === message,
          );
      if (!alreadyFiled) {
        this.store.saveMemberNotification({
          id: `notif_${randomUUID()}`,
          member_id: member.id,
          kind: notificationKind,
          title: notificationTitle,
          body: message,
          ...(request.tab ? { tab: request.tab } : {}),
          ...(request.important ? { important: true } : {}),
          created_at: nowIso,
        });
        portalNotified.push(member.id);
      }
      // The correspondence address when the member nominated one, their login address otherwise.
      // `email` is the departmental identity the account is keyed by; it is not necessarily a
      // mailbox anybody reads, and four members on the roster have no departmental address at all
      // while having had a correspondence address on file the whole time.
      // The alumni check-in may fall back to the Calendar email; see adminBotAlumniOutreachEmail for
      // why nobody else does, an admin override included.
      const outreachEmail =
        options.alumniCalendarFallback === true && adminBotIsAlumniMember(member)
          ? adminBotAlumniOutreachEmail(member)
          : adminBotOutreachEmail(member);
      const proposalInput =
        request.channel === "slack"
          ? member.slack_user_id
            ? {
                summary: `Nudge ${member.name} via Slack: ${truncateForSummary(message)}`,
                target: {
                  service: "slack",
                  channel: "slack",
                  target: member.slack_user_id,
                  recipientMemberId: member.id,
                },
                proposed_payload: {
                  channel: "slack",
                  tool: "message",
                  action: "send",
                  target: member.slack_user_id,
                  message: options.askReactions
                    ? withSlackReactionLegend(outboundMessage)
                    : outboundMessage,
                  ...(options.askReactions ? { reactions: true } : {}),
                },
                undo_plan: "Send a Slack follow-up correcting or retracting the message.",
              }
            : undefined
          : outreachEmail
            ? {
                summary: `Nudge ${member.name} via email: ${truncateForSummary(message)}`,
                target: {
                  service: "email",
                  channel: "email",
                  target: outreachEmail,
                  recipientMemberId: member.id,
                },
                // No `reply_to` and no `from`: the mail leaves from AdminBot's own mailbox and a
                // reply lands back there, where the reminder-reply pass reads it.
                proposed_payload: {
                  channel: "email",
                  to: outreachEmail,
                  subject: request.subject?.trim(),
                  body: outboundEmail.body,
                  body_html: outboundEmail.body_html,
                },
                undo_plan: "Send an email follow-up correcting or retracting the message.",
              }
            : undefined;
      if (!proposalInput) {
        skipped.push({
          member_id: memberId,
          reason:
            request.channel === "slack"
              ? "member has no slack_user_id"
              : "member has no correspondence or account email",
        });
        continue;
      }
      const created_ = this.createProposal({ type: "member_nudge.send", ...proposalInput });
      if (!created_.ok) {
        skipped.push({ member_id: memberId, reason: created_.error.message });
        continue;
      }
      const actionId = created_.payload.id;
      const executed = await this.execute(actionId, { dry_run: false });
      if (!executed.ok) {
        skipped.push({ member_id: memberId, reason: executed.error.message });
        // A 502 is the connector raising mid-send (executeOnce's catch), so the DM may or may not
        // have gone out -- unless gog's error says the request never got that far (expired token,
        // missing binary, network down, rate-limited past its retries). Everything else was
        // refused before any send was attempted.
        deliveries.push({
          member_id: memberId,
          outcome:
            executed.status === 502 && !gogFailedBeforeSending(executed.error.message)
              ? "unknown"
              : "failed",
          action_id: actionId,
          reason: executed.error.message,
        });
        continue;
      }
      deliveries.push({
        member_id: memberId,
        outcome: executed.payload.status === "executed" ? "executed" : "not_delivered",
        action_id: actionId,
      });
      created.push(this.store.getProposal(actionId) ?? created_.payload);
    }
    const outcomeCount = (outcome: AdminBotMemberNudgeDelivery["outcome"]) =>
      deliveries.filter((entry) => entry.outcome === outcome).length;
    this.recordAudit({
      type: "member_nudge.sent",
      actor,
      details: {
        channel: request.channel,
        requested: request.recipient_member_ids.length,
        created: created.length,
        skipped: skipped.length,
        // Told in the portal: a notification was actually filed. It used to be everyone who
        // resolved to a member, which counted alumni, the off-list and the opted-out -- none of
        // whom get a notification -- and read as "ten notified" beside two executed Slack sends.
        notified: portalNotified.length,
        portal_notified: portalNotified.length,
        // The channel send, counted apart from the portal. `executed` is AdminBot's side of the
        // send, not a provider receipt; `unknown` needs reconciling, not resending.
        executed: outcomeCount("executed"),
        not_delivered: outcomeCount("not_delivered"),
        failed: outcomeCount("failed"),
        unknown: outcomeCount("unknown"),
        ...(outcomeCount("unknown") > 0
          ? {
              unknown_action_ids: deliveries
                .filter((entry) => entry.outcome === "unknown")
                .map((entry) => entry.action_id),
            }
          : {}),
        important: Boolean(request.important),
        ...(cleaned.stripped ? { personal_sign_off_removed: true } : {}),
      },
    });
    return {
      ok: true,
      status: 200,
      payload: { created, skipped, portal_notified: portalNotified, deliveries },
    };
  }

  /** POST /papers/{paper_id}/nudge: see service.paper-author-nudge.ts. */
  async nudgePaperAuthors(
    paperId: string,
    request: AdminBotPaperAuthorNudgeRequest,
    actor: string,
  ): Promise<AdminBotServiceResponse<PaperAuthorNudgeResult>> {
    const sender = this.store.getLabMember(actor);
    const senderNames = sender ? [sender.name, sender.preferred_name ?? ""].filter(Boolean) : [];
    return await nudgePaperAuthors(
      {
        getPaper: (id) => this.store.getPaper(id),
        listLabMembers: () => this.store.listLabMembers(),
        headProfessorMemberId: this.resolveSettings().head_professor_member_id?.trim(),
        sendMemberNudge: (nudge, link) => this.sendMemberNudge(nudge, actor, { link }),
        cleanMessage: (message) => cleanNudgeMessage(message, senderNames).message,
        createProposal: (proposal) => this.createProposal(proposal),
        execute: (actionId, execution) => this.execute(actionId, execution),
        recordAudit: (type, details) =>
          this.recordAudit({ type: type as AdminBotAuditEvent["type"], actor, details }),
      },
      paperId,
      request,
    );
  }

  /**
   * Leaving: the date the member keeps, the status only an admin can set, and the ceremony.
   *
   * Three messages with three audiences, because they are three different asks. The member is asked
   * whether their finishing month is still right, since they are the only one who knows and the
   * field is theirs. The admins are asked to make the transition once it has passed, because
   * `status` is privileged -- nobody declares themselves alumni -- and because flipping it has
   * access consequences a sweep should not perform on its own. And somebody is asked to book the
   * ceremony while the year's graduates are still reachable.
   *
   * Each is said once per month value, so a member who moves their date is asked again about the
   * new one and not about the old.
   */
  async sweepGraduations(
    actor: string,
    options: { nowIso?: string } = {},
  ): Promise<
    AdminBotServiceResponse<{
      confirmed: Array<{ member_id: string; month: string }>;
      transitions: Array<{ member_id: string; month: string }>;
      ceremony?: { year: number; graduates: number };
      skipped: AdminBotMemberNudgeSkip[];
    }>
  > {
    const now = options.nowIso ? new Date(options.nowIso) : new Date();
    const nowIso = now.toISOString();
    const members = this.store.listLabMembers();
    const ledger = this.nudgeLedgerIndex();
    const confirmed: Array<{ member_id: string; month: string }> = [];
    const transitions: Array<{ member_id: string; month: string }> = [];
    const skipped: AdminBotMemberNudgeSkip[] = [];

    const alreadySaid = (subject: string) => this.hasNudgeBeenSaid(ledger, "graduation", subject);
    const remember = (subject: string, memberId: string) =>
      this.markNudgeSaid("graduation", subject, memberId, nowIso);

    const actions = graduationActions(members, now);
    const dueTransitions: Array<{ member_name: string; month: string; months_since: number }> = [];
    for (const action of actions) {
      const subject = `${action.kind}|${action.member_id}|${action.month}`;
      if (alreadySaid(subject)) {
        continue;
      }
      if (action.kind === "confirm") {
        const sent = await this.sendMemberNudge(
          {
            channel: "slack",
            recipient_member_ids: [action.member_id],
            message: buildGraduationConfirmMessage(action),
            kind: "nudge",
            title: "Is your finishing month still right?",
            tab: "profile",
          },
          actor,
        );
        remember(subject, action.member_id);
        if (!sent.ok) {
          skipped.push({ member_id: action.member_id, reason: sent.error.message });
          continue;
        }
        skipped.push(...sent.payload.skipped);
        confirmed.push({ member_id: action.member_id, month: action.month });
        continue;
      }
      dueTransitions.push({
        member_name: action.member_name,
        month: action.month,
        months_since: action.months_since,
      });
      transitions.push({ member_id: action.member_id, month: action.month });
      remember(subject, action.member_id);
    }

    // The transition list and the ceremony both go to the admins. Resolved once: an installation
    // with no head professor set still has admins on the roster, and silently saying nothing about
    // people who have left is the worse failure.
    const recipients = this.adminNoticeRecipients();
    if (dueTransitions.length) {
      if (!recipients.length) {
        skipped.push({ member_id: "admins", reason: "no admin has a linked Slack account" });
      } else {
        const sent = await this.sendMemberNudge(
          {
            channel: "slack",
            recipient_member_ids: recipients,
            message: buildGraduationTransitionMessage(dueTransitions),
            kind: "nudge",
            title:
              dueTransitions.length === 1
                ? "A member's finishing month has passed"
                : "Finishing months have passed",
            tab: "adminbotMembers",
          },
          actor,
        );
        if (!sent.ok) {
          skipped.push({ member_id: "admins", reason: sent.error.message });
        } else {
          skipped.push(...sent.payload.skipped);
        }
      }
    }

    const ceremony = graduationCeremony(members, now);
    // Reported only when it was actually raised this run. Reporting the upcoming ceremony every
    // time would print it in the cron summary every week for three months, which reads as the
    // reminder having fired again.
    let ceremonyRaised: typeof ceremony;
    if (ceremony && !alreadySaid(`ceremony|${ceremony.year}`)) {
      if (!recipients.length) {
        skipped.push({ member_id: "admins", reason: "no admin has a linked Slack account" });
      } else {
        const sent = await this.sendMemberNudge(
          {
            channel: "slack",
            recipient_member_ids: recipients,
            message: buildGraduationCeremonyMessage(ceremony),
            kind: "nudge",
            title: `${ceremony.year} graduation ceremony`,
            tab: "adminbotCalendar",
          },
          actor,
        );
        for (const recipient of recipients) {
          remember(`ceremony|${ceremony.year}`, recipient);
        }
        ceremonyRaised = ceremony;
        if (!sent.ok) {
          skipped.push({ member_id: "admins", reason: sent.error.message });
        } else {
          skipped.push(...sent.payload.skipped);
        }
      }
    }

    this.recordAudit({
      type: "graduation.swept",
      actor,
      details: {
        confirm_lead_months: adminBotGraduationConfirmLeadMonths,
        confirmed: confirmed.length,
        transitions: transitions.length,
        ceremony: ceremonyRaised?.year,
        skipped: skipped.length,
      },
    });
    return {
      ok: true,
      status: 200,
      payload: {
        confirmed,
        transitions,
        ...(ceremonyRaised
          ? { ceremony: { year: ceremonyRaised.year, graduates: ceremonyRaised.graduates.length } }
          : {}),
        skipped,
      },
    };
  }

  /**
   * Who hears about the lab's administrative chores: departures, theses waiting to be graded.
   *
   * The lab manager when one is configured, and every other Slack-linked admin otherwise. Not the
   * head professor either way: a finishing month that has passed is administration, and the
   * professor is the person an ignored nudge escalates *towards* rather than the person who files
   * the paperwork. Routing it to them made AdminBot mail the professor about every departure in
   * the lab, which is the nagging `escalateStaleNudges` is careful to avoid.
   *
   * Not both branches at once: a lab whose manager is also its only other admin would otherwise
   * get each message twice.
   */
  private adminNoticeRecipients(): string[] {
    const settings = this.resolveSettings();
    const headProfessorId = settings.head_professor_member_id?.trim();
    const labManagerId = settings.lab_manager_member_id?.trim();
    if (labManagerId && this.store.getLabMember(labManagerId)?.slack_user_id) {
      return [labManagerId];
    }
    return this.store
      .listLabMembers()
      .filter(
        (member) =>
          adminBotIsAdminOrAbove(member.privilege_level) &&
          member.slack_user_id &&
          member.status !== "alumni" &&
          member.id !== headProfessorId,
      )
      .map((member) => member.id);
  }

  /**
   * The two things a thesis date on somebody's own timeline is worth saying.
   *
   * Before it: the member is pointed at the guidebook section on submitting, two weeks out, while
   * reading it can still change what they do. After it: the head professor is asked to grade what
   * was due, five days on.
   *
   * The date is the member's own milestone rather than a field the lab keeps about them, which is
   * the right source and also the fragile one -- so moving a thesis re-arms both messages, because
   * the ledger subject carries the date. Re-saving the same timeline does not.
   *
   * The grading reminder is one message however many theses are due, addressed to the professor
   * about them. Unlike the escalation DM the member is not in it: this is a task of hers, and a
   * student who has just submitted does not need to watch their supervisor being reminded to mark
   * it.
   */
  async sweepThesisMilestones(
    actor: string,
    options: { nowIso?: string } = {},
  ): Promise<
    AdminBotServiceResponse<{
      guidance: Array<{ member_id: string; date: string; days_until: number }>;
      grading: Array<{ member_id: string; date: string; days_since: number }>;
      skipped: AdminBotMemberNudgeSkip[];
    }>
  > {
    const now = options.nowIso ? new Date(options.nowIso) : new Date();
    const nowIso = now.toISOString();
    const ledger = this.nudgeLedgerIndex();
    const actions = thesisMilestoneActions(thesisMilestones(this.store.listLabMembers()), now);
    const guidance: Array<{ member_id: string; date: string; days_until: number }> = [];
    const gradingDue: Array<{
      member_id: string;
      member_name: string;
      label: string;
      date: string;
      days_since: number;
    }> = [];
    const skipped: AdminBotMemberNudgeSkip[] = [];

    const alreadySaid = (subject: string) =>
      this.hasNudgeBeenSaid(ledger, "thesis_milestone", subject);
    const remember = (subject: string, memberId: string) =>
      this.markNudgeSaid("thesis_milestone", subject, memberId, nowIso);

    for (const action of actions) {
      const subject = thesisLedgerSubject(action);
      if (alreadySaid(subject)) {
        continue;
      }
      if (action.kind === "guidance") {
        const sent = await this.sendMemberNudge(
          {
            channel: "slack",
            recipient_member_ids: [action.member_id],
            message: buildThesisGuidanceMessage(action),
            kind: "nudge",
            title: "Your thesis deadline is coming up",
            tab: "adminbotTimeAvailability",
          },
          actor,
        );
        // Stamped either way: a member with no Slack still got the notification, and a failure that
        // re-fired nightly would be a fortnight of identical messages.
        remember(subject, action.member_id);
        if (!sent.ok) {
          skipped.push({ member_id: action.member_id, reason: sent.error.message });
          continue;
        }
        skipped.push(...sent.payload.skipped);
        guidance.push({
          member_id: action.member_id,
          date: action.date,
          days_until: action.days_until,
        });
        continue;
      }
      gradingDue.push({
        member_id: action.member_id,
        member_name: action.member_name,
        label: action.label,
        date: action.date,
        days_since: action.days_since,
      });
    }

    if (gradingDue.length) {
      // The lab manager, not the professor who will actually do the grading. The reminder still
      // exists to get a thesis graded, but AdminBot chasing the PI directly is the thing this
      // system does not do -- the desk that tracks the chore is the one that can act on a list of
      // them, and it is a person the escalation path is allowed to reach.
      const recipients = this.adminNoticeRecipients();
      if (!recipients.length) {
        skipped.push({
          member_id: "lab_manager",
          reason: "no admin with a linked Slack account to remind",
        });
      } else {
        const sent = await this.sendMemberNudge(
          {
            channel: "slack",
            recipient_member_ids: recipients,
            message: buildThesisGradingMessage(gradingDue),
            kind: "nudge",
            title: gradingDue.length === 1 ? "A thesis is ready to grade" : "Theses ready to grade",
            tab: "adminbotMembers",
          },
          actor,
        );
        // One ledger row per thesis, stamped against the desk that was asked. The key is the
        // subject, so stamping it once per recipient would be the same row rewritten.
        for (const action of gradingDue) {
          remember(`thesis|grading|${action.member_id}|${action.date}`, recipients[0] ?? "");
        }
        if (!sent.ok) {
          skipped.push({ member_id: recipients[0] ?? "lab_manager", reason: sent.error.message });
        } else {
          skipped.push(...sent.payload.skipped);
        }
      }
    }

    this.recordAudit({
      type: "thesis_milestones.swept",
      actor,
      details: {
        lead_days: adminBotThesisGuidanceLeadDays,
        grading_delay_days: adminBotThesisGradingDelayDays,
        guidance: guidance.length,
        grading: gradingDue.length,
        skipped: skipped.length,
      },
    });
    return {
      ok: true,
      status: 200,
      payload: {
        guidance,
        grading: gradingDue.map((action) => ({
          member_id: action.member_id,
          date: action.date,
          days_since: action.days_since,
        })),
        skipped,
      },
    };
  }

  /**
   * Puts people in their city's Slack channel, once per channel.
   *
   * A city gets a channel at four members, which is the point where "the Zurich people" is a group
   * rather than two colleagues who already talk. Below it, creating a room is how a workspace ends
   * up with a directory of dead ones.
   *
   * Added, not asked -- the lab's call -- but added *once per channel*. `city_channels_invited` is
   * the whole opt-out: a member who is put in a channel and leaves stays left, because without a
   * stamp the next sweep would put them back every few days, which is an argument with a person
   * that a cron job always wins. Reading channel membership instead would be the same bug in
   * better clothes: "not in the channel" is exactly what having left looks like.
   *
   * Per channel rather than one global flag, because the flag also suppressed the invite somebody
   * needs most: a member who moves from Toronto to Zürich was already stamped, so #group-zurich was
   * never offered. This sweep is additive only -- moving away from a city never removes anybody,
   * since leaving a room is the member's own call.
   *
   * The stamp goes on whether or not Slack accepted the invite, for the same reason: a workspace
   * that refuses (no such channel, the bot is not in it) must not turn into a nightly retry against
   * every member of that city.
   *
   * The member is told afterwards, with the city's guidebook section and how to leave.
   */
  /**
   * Reconcile one standing invite against the roster, and propose the removals.
   *
   * Proposes only. Every other membership sweep in here executes what it decides, and this one
   * deliberately does not: taking somebody off the lab calendar or the Monday meeting is read by
   * that person as a statement about whether they still belong, and the roster it is computed from
   * is a spreadsheet people forget to update. So the cron runs the arithmetic nightly and an admin
   * reads the names before anyone is uninvited.
   *
   * Attendees are passed in rather than read here because the calendar reader lives on the route
   * context, not the service. That also makes the whole decision testable without a Google account.
   */
  planInviteMembership(params: {
    surface: AdminBotInviteSurface;
    /** The configured meeting, which names the proposal and keys its dedupe. */
    eventId: string;
    /**
     * The series the removal is written to, when they differ from `eventId` -- a meeting edited
     * "this and following" lives on as several series, and the configured one may have ended.
     */
    eventIds?: readonly string[];
    calendarId?: string;
    attendees: readonly string[];
    actor: string;
  }): AdminBotServiceResponse<{
    surface: AdminBotInviteSurface;
    remove: AdminBotSurfaceRemoval[];
    keep: string[];
    unrecognized: string[];
    proposal_id?: string;
    /** Set when an identical removal was already waiting, so nothing new was filed. */
    reused?: boolean;
    /** Earlier pending removals for this meeting that the new one replaced. */
    superseded?: string[];
  }> {
    const eventId = params.eventId.trim();
    if (!eventId) {
      return serviceError(400, "event_id is required");
    }
    // An empty attendee list is what a failed calendar read looks like, and the resulting proposal
    // would write an empty attendee set over a real meeting. Refuse rather than compute.
    if (params.attendees.length === 0) {
      return serviceError(
        422,
        "the event has no attendees to reconcile — refusing to plan a write",
      );
    }

    const plan = surfaceMembershipPlan({
      members: this.store.listLabMembers(),
      attendees: params.attendees,
      surface: params.surface,
    });

    const targets = [...new Set((params.eventIds ?? []).map((id) => id.trim()).filter(Boolean))];
    const removed = plan.remove.map((entry) => entry.email);

    // The sweep runs daily and the answer rarely changes, so without this every morning filed
    // another copy of the same removal -- a queue of near-identical proposals, each carrying its
    // own snapshot, any of which an admin might approve. An identical one still waiting is reused;
    // a different one is replaced, so exactly one removal per meeting is ever pending. This runs
    // even when nobody is to be removed: a removal proposed yesterday for somebody the roster now
    // keeps must not stay approvable.
    const sameSet = (left: readonly unknown[], right: readonly string[]) =>
      left.length === right.length &&
      [...left]
        .map((value) => String(value).toLowerCase())
        .toSorted()
        .join(",") ===
        [...right]
          .map((value) => value.toLowerCase())
          .toSorted()
          .join(",");
    const superseded: string[] = [];
    let kept: string | undefined;
    for (const pending of this.store.listProposalsByType("calendar.remove_attendees")) {
      if (pending.status !== "pending") {
        continue;
      }
      const payload = (pending.proposed_payload ?? {}) as Record<string, unknown>;
      if ((payload.meeting_series ?? payload.event_id) !== eventId) {
        continue;
      }
      const pendingTargets = Array.isArray(payload.event_ids) ? payload.event_ids : [];
      const pendingRemoved = Array.isArray(payload.removed_attendees)
        ? payload.removed_attendees
        : [];
      if (
        !kept &&
        removed.length > 0 &&
        sameSet(pendingRemoved, removed) &&
        sameSet(pendingTargets, targets)
      ) {
        kept = pending.id;
        continue;
      }
      const withdrawn = this.removePending(pending.id, {
        actor: params.actor,
        note: "superseded by a newer membership sweep of the same meeting",
      });
      if (withdrawn.ok) {
        superseded.push(pending.id);
      }
    }
    if (kept) {
      return {
        ok: true,
        status: 200,
        payload: {
          surface: params.surface,
          ...plan,
          proposal_id: kept,
          reused: true,
          ...(superseded.length > 0 ? { superseded } : {}),
        },
      };
    }
    if (plan.remove.length === 0) {
      return {
        ok: true,
        status: 200,
        payload: {
          surface: params.surface,
          ...plan,
          ...(superseded.length > 0 ? { superseded } : {}),
        },
      };
    }

    const label =
      params.surface === "group_meeting" ? "the Monday group meeting" : "the lab calendar";
    const proposed = this.createProposal({
      type: "calendar.remove_attendees",
      summary: `Remove ${plan.remove.length} ${
        plan.remove.length === 1 ? "person" : "people"
      } from ${label}: ${plan.remove.map((entry) => `${entry.member_name} (${entry.reason})`).join(", ")}`,
      target: { service: "calendar", channel: "calendar", target: targets[0] ?? eventId },
      proposed_payload: {
        ...(params.calendarId ? { calendar_id: params.calendarId } : {}),
        event_id: targets[0] ?? eventId,
        ...(targets.length > 0 ? { event_ids: targets, meeting_series: eventId } : {}),
        // The approver reads who is being dropped. `remaining_attendees` is what the guest list
        // looked like when this was planned, for the reader; the connector subtracts the removed
        // people from the event as it stands at execution instead of writing this snapshot back.
        removed_attendees: removed,
        remaining_attendees: plan.keep,
      },
      undo_plan: "Re-invite the removed attendees with calendar.add_attendees.",
    });
    if (!proposed.ok) {
      return proposed;
    }

    this.recordAudit({
      type: "invite_membership.planned",
      actor: params.actor,
      details: {
        surface: params.surface,
        event_id: eventId,
        remove: plan.remove.length,
        keep: plan.keep.length,
        unrecognized: plan.unrecognized.length,
      },
    });

    return {
      ok: true,
      status: 200,
      payload: {
        surface: params.surface,
        ...plan,
        proposal_id: proposed.payload.id,
        ...(superseded.length > 0 ? { superseded } : {}),
      },
    };
  }

  /**
   * Bring the roster's membership and Member Type into line with the lab's spreadsheet.
   *
   * The spreadsheet is where membership is decided and the database is what every sweep reads, and
   * they drifted because keeping them together was somebody's job to remember. This is that job,
   * run nightly.
   *
   * What it does and does not do is the whole design:
   *
   *   - **Applies** Member Type onto existing members. That column is governance-owned
   *     (`SELF_PROFILE_PRIVILEGED_FIELDS`) and the spreadsheet *is* the governance record, so
   *     copying it across is transcription, not a decision. Stamped `import`, so the adoption rate
   *     does not credit it to the member.
   *   - **Proposes** every external consequence. A Member Type change can take somebody out of a
   *     Slack room, and a person losing a conversation they were part of is not something a cron
   *     job gets to do quietly. `slack.remove_from_channel` is T3/admin, and nothing here executes.
   *   - **Reports** joiners and leavers without touching either. A sheet row matching nobody is far
   *     more often a person onboarding than a member to create -- and creating one is an access
   *     grant, which is exactly what a sync must never make on its own. A member matching no sheet
   *     row is far more often an address the sheet spells differently than a departure.
   *
   * The lab calendar and the Monday meeting are deliberately absent from the proposals, and that is
   * not an omission: `adminbot-meeting-membership` already reconciles both against the roster every
   * morning through `planInviteMembership`, reading the same `belongsOnSurface` this sync reports
   * against. Filing calendar removals here as well would produce two proposals to drop one person
   * from one meeting. The delta still reports the surfaces so the summary says what is coming.
   */
  /**
   * The weekly onboarding pass: who the sheet says is new or newly re-typed, and has not been
   * mailed about it.
   *
   * The spreadsheet is the source of truth for membership, and two of its edits should produce a
   * mail -- a row appearing, and Member Type changing. Detection is `planOnboardingSweep`, which
   * unions the live sheet/database mismatch with the `roster_sync.member_type_changed` rows the
   * nightly sync leaves behind; see that module for why neither source alone is enough.
   *
   * Two ledgers, both already in the audit trail and neither invented here. `onboarding.guide_sent`
   * is what stops a second mail -- it records `{ template_id, recipient }` on every send the
   * Onboarding tab has ever made, which is why the sweep keys on the address. `onboarding_sweep.ran`
   * is how the next run knows which applied changes it has already seen.
   *
   * Members *are* created, which `syncMemberRoster` deliberately refuses to do. The difference is
   * the intent: that sweep reconciles two columns and a created member would be a side effect of a
   * type edit, whereas a row appearing here is the lab saying somebody joined. The safety rails
   * still hold -- nothing from the sheet sets privilege, status, access or email domain, so a new
   * record lands at `external_collaborator` like every other import until an admin raises it.
   *
   * Mail goes out as an `onboarding.send_guide` proposal, never directly. That action executes
   * through the same sender the Onboarding tab uses -- so the Slack Connect invite, the Drive
   * folder, the project channels and the DCS request all happen, which a bare `email.send` would
   * have promised and skipped -- and it is T3, so a human still looks at each joiner before the
   * lab writes to them.
   */
  sweepOnboardingMail(params: {
    sheet: RosterSheetParse;
    actor: string;
    dryRun?: boolean;
  }): AdminBotServiceResponse<
    OnboardingSweepPlan & { created: string[]; proposals: string[]; since: string }
  > {
    if (params.sheet.rows.length === 0) {
      // The same refusal syncMemberRoster makes, for the same reason: an empty read is what a bad
      // range or a revoked token looks like, and the plan built from it calls every member new.
      return serviceError(
        422,
        "the member sheet returned no usable rows -- refusing to sweep onboarding against an empty read",
      );
    }
    const members = this.store.listLabMembers();
    const plan = planRosterSync({ sheet: params.sheet, members });
    const events = this.store.listAuditEvents();

    // Where the last pass got to. Absent on the first run, which is what makes that run fall back
    // to the live mismatch -- the state the lab is in before any of this has ever looked.
    const since =
      events
        .filter((event) => event.type === "onboarding_sweep.ran")
        .map((event) => event.timestamp)
        .toSorted()
        .at(-1) ?? "";
    const appliedChanges: Array<{ member_id: string; to: string }> = [];
    const alreadyMailed = new Set<string>();
    for (const event of events) {
      if (event.type === "roster_sync.member_type_changed" && event.timestamp > since) {
        const details = event.details as { member_id?: unknown; to?: unknown } | undefined;
        if (typeof details?.member_id === "string" && typeof details.to === "string") {
          appliedChanges.push({ member_id: details.member_id, to: details.to });
        }
        continue;
      }
      if (event.type === "onboarding.guide_sent") {
        const details = event.details as
          | { template_id?: unknown; recipient?: unknown; sent?: unknown }
          | undefined;
        // `sent: false` is a recorded attempt that did not go out, so it must not suppress a retry.
        if (
          details?.sent === true &&
          typeof details.template_id === "string" &&
          typeof details.recipient === "string"
        ) {
          alreadyMailed.add(`${details.recipient.trim().toLowerCase()}:${details.template_id}`);
        }
      }
    }

    const swept = planOnboardingSweep({
      plan,
      appliedChanges,
      memberById: (memberId) => this.store.getLabMember(memberId),
      alreadyMailed,
      // Retired ids too: a merged duplicate's name slug must not be handed out again to the sheet
      // row that created it in the first place.
      knownMemberIds: new Set(
        members.flatMap((member) => [member.id, ...(member.former_member_ids ?? [])]),
      ),
    });

    const created: string[] = [];
    const proposals: string[] = [];
    if (!params.dryRun) {
      for (const row of swept.create) {
        // Name and email only. Privilege, status and access are governance fields and the sheet is
        // not an authorization surface -- the same rule adminbot-member-sheet-poller states and the
        // service principal enforces again.
        // Created at the least-privileged level: the sheet is not an authorization surface. The
        // route files a `lab_member.enroll` for each, and an admin approving that is what sets the
        // level the Member Type implies.
        const saved = this.upsertLabMember(
          {
            id: row.member_id,
            name: row.name,
            email: row.email,
            ...(row.calendar_email ? { calendar_email: row.calendar_email } : {}),
            member_type: row.member_type,
          },
          { source: "import", actor: params.actor },
        );
        if (saved.ok) {
          created.push(row.member_id);
        } else {
          swept.skipped.push({ name: row.name, reason: saved.error.message });
        }
      }
      for (const row of swept.mail) {
        const recipient = row.member_id ? this.store.getLabMember(row.member_id) : undefined;
        const slackEmail = recipient && adminBotSlackInviteEmail(recipient);
        const created_ = this.createProposal({
          type: "onboarding.send_guide",
          summary: `Onboarding guide (${row.template_id}) to ${row.name} <${row.email}> -- ${row.reason}`,
          target: { service: "google", channel: "email", target: row.email },
          proposed_payload: {
            template_id: row.template_id,
            name: row.name,
            email: row.email,
            ...(slackEmail && slackEmail !== row.email ? { slack_email: slackEmail } : {}),
            ...(row.member_id ? { member_id: row.member_id } : {}),
          },
          undo_plan:
            "None: the mail is sent and the Slack invite minted. Follow up with the recipient directly.",
        });
        if (created_.ok) {
          proposals.push(created_.payload.id);
        } else {
          swept.skipped.push({ name: row.name, reason: created_.error.message });
        }
      }
      this.recordAudit({
        type: "onboarding_sweep.ran",
        actor: params.actor,
        details: {
          created,
          owed_mail: swept.mail.map((row) => row.email),
          proposals: proposals.length,
          skipped: swept.skipped.length,
        },
      });
    }
    return { ok: true, status: 200, payload: { ...swept, created, proposals, since } };
  }

  /**
   * Puts one member through onboarding, the same way a row appearing in the sheet does.
   *
   * Written for the Add-member button on the Members tab. Adding somebody to the roster by hand
   * and onboarding them used to be two unrelated errands -- the button created the record, and the
   * mail that tells a new person where their Drive folder is, what Slack they are being invited to
   * and that their CS account has been requested only ever went out from the Onboarding tab's
   * sheet selection or from the weekly sweep. A member added here was onboarded when somebody
   * remembered to go and do it.
   *
   * `onboarding.send_guide` rather than a composed `email.send`, for the reason that action type
   * exists: the send provisions the things the copy promises. It is T3/admin, so an approver still
   * reads the card before the lab writes to a stranger -- adding a roster row is not consent to
   * mail them.
   *
   * Refuses rather than half-onboards, and names why: no address to write to, a Member Type whose
   * onboarding is the backend access grant rather than a mail, or a guide this person has already
   * been sent or is already queued for. The caller reports that reason next to the member it has
   * just saved.
   */
  queueOnboardingGuideForMember(params: {
    memberId: string;
    actor: string;
    subjectOverride?: string;
    bodyOverride?: string;
    /** A minimal contact email while the role-specific guide still needs setup or review. */
    basicWelcome?: boolean;
    slackChannels?: readonly string[];
    /** The Onboarding tab's per-row address override; the record's email otherwise. */
    email?: string;
    /** Template values the sheet does not hold, collected by the Onboarding tab. */
    values?: Record<string, string>;
    /**
     * An admin's explicit request to mail the guide again to somebody it has already reached, for
     * the mail that went to spam or was never read. Never set by the sweep or the sheet import.
     */
    resend?: boolean;
    /**
     * An admin sending the guide now, in their own session: retire a copy still waiting in Pending
     * Actions instead of refusing, so the click files and sends a fresh one. Only for a caller that
     * will approve what this returns -- set without one, the waiting copy would just be lost.
     */
    replaceWaiting?: boolean;
  }): AdminBotServiceResponse<{ proposal_id: string; template_id: string; email: string }> {
    const member = this.store.getLabMember(params.memberId);
    if (!member) {
      return serviceError(404, `no member ${params.memberId}`);
    }
    // The same resolver every other member-facing mail uses: the correspondence address the lab
    // writes to (an alumnus's personal mailbox, say), else the login address. Sending the
    // role-specific guide to the login address alone mailed alumni at a university box they had
    // already lost, while the correspondence address an admin had set sat unused.
    const email = params.email?.trim() || adminBotOutreachEmail(member) || "";
    if (!email) {
      return serviceError(
        422,
        `${member.name || member.id} has no email address, so there is nowhere to send an onboarding guide`,
      );
    }
    const template = params.basicWelcome
      ? { ok: true as const, templateId: "welcome" }
      : templateForMemberType(member.member_type);
    if (!template.ok) {
      return serviceError(422, template.reason);
    }
    const recipient = email.toLowerCase();
    if (params.basicWelcome && !params.resend && !params.subjectOverride && !params.bodyOverride) {
      // Only reuse the unedited standard welcome for this exact person. Enrollment approval
      // must not approve a manually rewritten email or somebody else's pending proposal.
      const matching = this.store.listProposalsByType("onboarding.send_guide").filter((stored) => {
        const payload = (stored.proposed_payload ?? {}) as Record<string, unknown>;
        return (
          ["pending", "approved", "executed"].includes(stored.status) &&
          Object.keys(payload).length === 4 &&
          payload.template_id === "welcome" &&
          payload.member_id === member.id &&
          payload.name === member.name &&
          payload.email === email
        );
      });
      const existing = matching.find((stored) => stored.status === "executed") ?? matching[0];
      if (existing) {
        return {
          ok: true,
          status: 200,
          payload: { proposal_id: existing.id, template_id: "welcome", email },
        };
      }
    }
    // The same two ledgers `sweepOnboardingMail` keys on -- a guide already sent, and one already
    // waiting for an approver. Pressing Add member twice on one id, or adding somebody the weekly
    // sweep has already picked up, must not put a second copy of the same mail in front of them.
    const alreadySent = this.store.listAuditEvents().some((event) => {
      if (event.type !== "onboarding.guide_sent") {
        return false;
      }
      const details = event.details as
        | { template_id?: unknown; recipient?: unknown; sent?: unknown }
        | undefined;
      // `sent: false` is a recorded attempt that never went out, so it must not block a retry.
      return (
        details?.sent === true &&
        details.template_id === template.templateId &&
        typeof details.recipient === "string" &&
        details.recipient.trim().toLowerCase() === recipient
      );
    });
    if (alreadySent && !params.resend) {
      return serviceError(
        409,
        `the ${template.templateId} onboarding guide has already been sent to ${email}`,
      );
    }
    const earlier = this.store.listProposalsByType("onboarding.send_guide").filter((stored) => {
      const payload = (stored.proposed_payload ?? {}) as Record<string, unknown>;
      return (
        payload.template_id === template.templateId &&
        typeof payload.email === "string" &&
        payload.email.trim().toLowerCase() === recipient
      );
    });
    // A resend lifts only the "already reached them" refusal. A copy still waiting for an
    // approver is refused either way: approving that one is the resend, and filing a second
    // would put two of the same mail in the queue.
    const waitingCopies = earlier.filter(
      (stored) => stored.status === "pending" || stored.status === "approved",
    );
    const executed = earlier.some((stored) => stored.status === "executed");
    if (waitingCopies.length > 0 && params.replaceWaiting && (!executed || params.resend)) {
      // Retired, not approved: a waiting copy may carry a subject, body or values somebody else
      // composed (the agent files these through POST /proposals), and the admin's click approves
      // only the guide composed below. Removing it is recorded like a Pending Actions removal.
      for (const stored of waitingCopies) {
        this.removePending(stored.id, {
          actor: params.actor,
          note: "superseded: an admin sent this guide directly",
        });
      }
    }
    const waiting = waitingCopies.length > 0 && !params.replaceWaiting;
    if (waiting || (executed && !params.resend)) {
      return serviceError(
        409,
        `the ${template.templateId} onboarding guide for ${email} is already queued or sent`,
      );
    }
    const resend = params.resend === true && (alreadySent || executed);
    const slackEmail = adminBotSlackInviteEmail(member);
    const proposal = this.createProposal({
      type: "onboarding.send_guide",
      summary: resend
        ? `Resend onboarding guide (${template.templateId}) to ${member.name || member.id} <${email}> -- requested by ${params.actor}`
        : `Onboarding guide (${template.templateId}) to ${member.name || member.id} <${email}> -- added to the roster by ${params.actor}`,
      target: { service: "google", channel: "email", target: email },
      proposed_payload: {
        template_id: template.templateId,
        name: member.name,
        email,
        member_id: member.id,
        ...(slackEmail && slackEmail !== email ? { slack_email: slackEmail } : {}),
        ...(params.subjectOverride ? { subject_override: params.subjectOverride } : {}),
        ...(params.bodyOverride ? { body_override: params.bodyOverride } : {}),
        // The first send already filed this person's DCS roster row; a second row would ask DCS
        // for a second account under a second password.
        ...(resend ? { resend: true, add_dcs_roster_row: false } : {}),
        ...(params.values && Object.keys(params.values).length > 0
          ? { values: params.values }
          : {}),
        ...(params.slackChannels?.length
          ? {
              slack_project_channels: [
                ...new Set(params.slackChannels.map((channel) => channel.trim())),
              ],
            }
          : {}),
      },
      undo_plan:
        "None: the mail is sent and the Slack invite minted. Follow up with the recipient directly.",
    });
    if (!proposal.ok) {
      return serviceError(proposal.status, proposal.error.message);
    }
    return {
      ok: true,
      status: 200,
      payload: { proposal_id: proposal.payload.id, template_id: template.templateId, email },
    };
  }

  syncMemberRoster(params: {
    sheet: RosterSheetParse;
    actor: string;
    dryRun?: boolean;
    /** Applies a plan that tripped the size guard. An admin who has looked at the sheet. */
    force?: boolean;
  }): AdminBotServiceResponse<AdminBotRosterSyncResult> {
    const members = this.store.listLabMembers();
    // An empty read is what every failure mode upstream looks like -- a bad range, a renamed tab, a
    // revoked token -- and the plan built from it says every member has left and every type is
    // cleared. Refuse before computing rather than after.
    if (params.sheet.rows.length === 0) {
      return serviceError(
        422,
        "the member sheet returned no usable rows -- refusing to sync a roster against an empty read",
      );
    }
    const plan = planRosterSync({ sheet: params.sheet, members });
    const refusal = params.force ? undefined : rosterSyncRefusal(plan, members.length);

    const applied: AdminBotRosterSyncApplied[] = [];
    const failed: { member_id: string; reason: string }[] = [];
    const proposals: AdminBotRosterSyncProposal[] = [];

    if (!refusal && !params.dryRun) {
      for (const change of plan.member_type_changes) {
        const existing = this.store.getLabMember(change.member_id);
        if (!existing) {
          failed.push({ member_id: change.member_id, reason: "member not found" });
          continue;
        }
        // Computed before the write, from the record as stored: afterwards there is nothing left to
        // diff against.
        const delta = memberTypeAccessDelta(existing, change.to);
        // A patch, not a replace. upsertLabMember merges over what is stored, so a sheet that knows
        // one column cannot blank the twenty-nine it does not.
        const saved = this.upsertLabMember(
          // `name` is required by the input type and unchanged here: it is resent from the stored
          // record rather than from the sheet, so a sync of one column cannot rename anybody.
          { id: existing.id, name: existing.name, member_type: change.to },
          { source: "import", actor: params.actor },
        );
        if (!saved.ok) {
          failed.push({ member_id: change.member_id, reason: saved.error.message });
          continue;
        }
        applied.push({ ...change, access: this.summarizeAccessDelta(delta) });
        this.recordAudit({
          type: "roster_sync.member_type_changed",
          actor: params.actor,
          details: {
            member_id: change.member_id,
            sheet_row: change.sheet_row,
            from: change.from ?? "",
            to: change.to,
            lab_calendar: delta.lab_calendar,
            group_meeting: delta.group_meeting,
            portal: delta.portal,
            revoked: delta.revoked.map((grant) => grant.item),
            granted: delta.granted.map((grant) => grant.item),
          },
        });
        proposals.push(...this.proposeAccessRevocations(existing, change, delta, params.actor));
      }
    }

    this.recordAudit({
      type: "roster_sync.completed",
      actor: params.actor,
      details: {
        sheet_rows: params.sheet.rows.length,
        roster_size: members.length,
        changes_planned: plan.member_type_changes.length,
        applied: applied.length,
        failed: failed.length,
        proposals: proposals.length,
        additions: plan.additions.length,
        absent: plan.absent.length,
        dry_run: params.dryRun === true,
        ...(refusal ? { refused: refusal } : {}),
      },
    });

    return {
      ok: true,
      status: 200,
      payload: {
        ...plan,
        applied,
        failed,
        proposals,
        roster_size: members.length,
        dry_run: params.dryRun === true,
        ...(refusal ? { refused: refusal } : {}),
        synced_at: new Date().toISOString(),
      },
    };
  }

  /** The parts of an access delta worth carrying back to a caller and an audit row. */
  private summarizeAccessDelta(delta: MemberTypeAccessDelta): AdminBotRosterSyncAccess {
    return {
      lab_calendar: delta.lab_calendar,
      group_meeting: delta.group_meeting,
      portal: delta.portal,
      granted: delta.granted.map((grant) => grant.item),
      revoked: delta.revoked.map((grant) => grant.item),
      slack_channels_to_remove: delta.slack_channels_to_remove,
      subgroup_pinned: delta.subgroup_pinned,
      consequential: hasAccessConsequences(delta),
    };
  }

  /**
   * The Slack removals a Member Type change implies, as proposals.
   *
   * Only removals. A newly granted room is an invitation, and inviting somebody into a conversation
   * off the back of a spreadsheet edit is a different decision with a different failure mode --
   * `adminbot-topic-channels` and the onboarding flow already own that direction, with the context
   * to say which rooms actually apply.
   *
   * A member with no linked Slack account produces no proposal and no error: there is nothing to
   * remove them from, and a sweep that failed on it would fail every night for the same 40 people.
   */
  private proposeAccessRevocations(
    member: AdminBotLabMember,
    change: RosterMemberTypeChange,
    delta: MemberTypeAccessDelta,
    actor: string,
  ): AdminBotRosterSyncProposal[] {
    const slackUserId = member.slack_user_id?.trim();
    if (!slackUserId || delta.slack_channels_to_remove.length === 0) {
      return [];
    }
    const proposals: AdminBotRosterSyncProposal[] = [];
    for (const channel of delta.slack_channels_to_remove) {
      const proposed = this.createProposal({
        type: "slack.remove_from_channel",
        summary: `Remove ${member.name} from #${channel} (member type ${
          change.from?.trim() || "unset"
        } -> ${change.to.trim() || "unset"})`,
        target: {
          service: "slack",
          channel: "slack",
          target: channel,
          recipientMemberId: member.id,
        },
        proposed_payload: { channel, user_id: slackUserId },
        undo_plan: "Invite the member back to the channel.",
      });
      if (!proposed.ok) {
        continue;
      }
      proposals.push({
        member_id: member.id,
        member_name: member.name,
        channel,
        proposal_id: proposed.payload.id,
      });
    }
    this.recordAudit({
      type: "roster_sync.access_revocations_proposed",
      actor,
      details: {
        member_id: member.id,
        channels: delta.slack_channels_to_remove,
        proposals: proposals.length,
      },
    });
    return proposals;
  }

  /**
   * Who belongs in the recommendation-letter help channel right now, and who no longer does.
   *
   * Eligibility uses each letter deadline, including its timezone, rather than request status
   * or edit timestamps. Completed applicants still have access during their deadline window.
   */
  recLetterChannelRoster(options: { nowIso?: string } = {}): {
    add: Array<{ member_id: string; member_name: string; slack_user_id: string }>;
    remove: Array<{
      member_id: string;
      member_name: string;
      slack_user_id: string;
      window_ends_at: string;
    }>;
    skipped: AdminBotMemberNudgeSkip[];
  } {
    const now = options.nowIso ? new Date(options.nowIso) : new Date();
    const state = new Map<string, { eligible: boolean; lastEnd: number }>();
    for (const request of this.store.listLogisticsRequests()) {
      if (request.kind !== "recommendation_letters") {
        continue;
      }
      const entry = state.get(request.member_id) ?? { eligible: false, lastEnd: 0 };
      if (request.status !== "declined" && request.status !== "withdrawn") {
        for (const school of request.schools ?? []) {
          if (
            !deadlineInstant(
              school.letter_deadline,
              school.letter_deadline_time,
              school.deadline_timezone,
            )
          ) {
            continue;
          }
          const boundary = (months: number) => {
            const date = new Date(`${school.letter_deadline}T00:00:00Z`);
            const day = date.getUTCDate();
            date.setUTCDate(1);
            date.setUTCMonth(date.getUTCMonth() + months);
            const lastDay = new Date(
              Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0),
            ).getUTCDate();
            date.setUTCDate(Math.min(day, lastDay));
            return Date.parse(
              deadlineInstant(
                date.toISOString().slice(0, 10),
                school.letter_deadline_time,
                school.deadline_timezone,
              ) ?? "",
            );
          };
          const start = boundary(-adminBotRecLetterChannelWindowMonths);
          const end = boundary(adminBotRecLetterChannelWindowMonths);
          if (Number.isFinite(start) && Number.isFinite(end)) {
            entry.eligible ||= start <= now.getTime() && now.getTime() <= end;
            entry.lastEnd = Math.max(entry.lastEnd, end);
          }
        }
      }
      state.set(request.member_id, entry);
    }

    const add: Array<{ member_id: string; member_name: string; slack_user_id: string }> = [];
    const remove: Array<{
      member_id: string;
      member_name: string;
      slack_user_id: string;
      window_ends_at: string;
    }> = [];
    const skipped: AdminBotMemberNudgeSkip[] = [];
    for (const [memberId, entry] of state) {
      const member = this.store.getLabMember(memberId);
      if (!member) {
        skipped.push({ member_id: memberId, reason: "member not found" });
        continue;
      }
      if (!member.slack_user_id?.trim()) {
        // Nothing to do either way: they cannot be put in a channel or taken out of one.
        skipped.push({ member_id: memberId, reason: "member has no slack_user_id" });
        continue;
      }
      const row = {
        member_id: memberId,
        member_name: member.name,
        slack_user_id: member.slack_user_id.trim(),
      };
      if (entry.eligible) {
        add.push(row);
      } else if (entry.lastEnd > 0 && entry.lastEnd < now.getTime()) {
        remove.push({ ...row, window_ends_at: new Date(entry.lastEnd).toISOString() });
      }
    }
    const byName = <T extends { member_name: string }>(left: T, right: T) =>
      left.member_name.localeCompare(right.member_name);
    return { add: add.toSorted(byName), remove: remove.toSorted(byName), skipped };
  }

  /**
   * Put the letter-request channel's membership where recLetterChannelRoster says it should be.
   *
   * Invites auto-execute; removals are proposed and wait for an admin. That asymmetry is
   * deliberate and matches the policy table: an unwanted invite is noise somebody can leave, while
   * a removal takes a conversation away from someone who was in it, decided by a three-month-old
   * timestamp they cannot see. A wrong invite is visible immediately; a wrong removal is noticed
   * when a room quietly stops being there.
   */
  async syncRecLetterChannel(
    actor: string,
    options: { nowIso?: string } = {},
  ): Promise<
    AdminBotServiceResponse<{
      channel: string;
      invited: Array<{ member_id: string; proposal_id: string }>;
      removal_proposals: Array<{ member_id: string; proposal_id: string; window_ends_at: string }>;
      skipped: AdminBotMemberNudgeSkip[];
    }>
  > {
    const roster = this.recLetterChannelRoster(options);
    const channel = ADMINBOT_REC_LETTER_CHANNEL;
    const invited: Array<{ member_id: string; proposal_id: string }> = [];
    const removalProposals: Array<{
      member_id: string;
      proposal_id: string;
      window_ends_at: string;
    }> = [];
    const skipped: AdminBotMemberNudgeSkip[] = [...roster.skipped];

    // The roster is rebuilt from the request log, not from who is in the channel, so without these
    // two checks every run re-invited everybody with an eligible deadline and re-proposed every removal
    // -- once a weekday that was clutter, hourly it would flood Pending Actions with copies.
    const history = (type: "slack.invite_to_channel" | "slack.remove_from_channel") =>
      this.store.listProposalsByType(type).filter((proposal) => {
        const payload = (proposal.proposed_payload ?? {}) as Record<string, unknown>;
        return payload.channel === channel;
      });
    const userOf = (proposal: AdminBotStoredProposal) =>
      String(((proposal.proposed_payload ?? {}) as Record<string, unknown>).user_id ?? "");
    const invites = history("slack.invite_to_channel");
    const removals = history("slack.remove_from_channel");
    // In the channel as far as AdminBot knows: its last executed move for them was an invite.
    const alreadyIn = (userId: string) => {
      const moves = [...invites, ...removals]
        .filter((proposal) => proposal.status === "executed" && userOf(proposal) === userId)
        .toSorted((left, right) => left.updated_at.localeCompare(right.updated_at));
      return moves.at(-1)?.type === "slack.invite_to_channel";
    };
    // One removal per expired deadline window, whatever became of it: pending waits for an admin, executed is
    // done, and rejected is an admin's answer that should not be asked again every hour.
    const removalFiledSince = (userId: string, windowEnd: string) =>
      removals.some((proposal) => userOf(proposal) === userId && proposal.created_at >= windowEnd);

    for (const person of roster.add) {
      if (alreadyIn(person.slack_user_id)) {
        continue;
      }
      const proposed = this.createProposal({
        type: "slack.invite_to_channel",
        summary: `Add ${person.member_name} to #${channel} (within three months of a letter deadline)`,
        target: {
          service: "slack",
          channel: "slack",
          target: channel,
          recipientMemberId: person.member_id,
        },
        proposed_payload: { channel, user_id: person.slack_user_id },
        undo_plan: "Leave the channel, or have an admin remove the member from it.",
      });
      if (!proposed.ok) {
        skipped.push({ member_id: person.member_id, reason: proposed.error.message });
        continue;
      }
      const executed = await this.execute(proposed.payload.id, { dry_run: false });
      if (!executed.ok) {
        skipped.push({ member_id: person.member_id, reason: executed.error.message });
        continue;
      }
      invited.push({ member_id: person.member_id, proposal_id: proposed.payload.id });
    }

    for (const person of roster.remove) {
      if (removalFiledSince(person.slack_user_id, person.window_ends_at)) {
        continue;
      }
      // Proposed only. Nothing here executes it -- see the header and the policy table.
      const proposed = this.createProposal({
        type: "slack.remove_from_channel",
        summary: `Remove ${person.member_name} from #${channel} (deadline window ended ${person.window_ends_at.slice(0, 10)})`,
        target: {
          service: "slack",
          channel: "slack",
          target: channel,
          recipientMemberId: person.member_id,
        },
        proposed_payload: { channel, user_id: person.slack_user_id },
        undo_plan: "Invite the member back to the channel.",
      });
      if (!proposed.ok) {
        skipped.push({ member_id: person.member_id, reason: proposed.error.message });
        continue;
      }
      removalProposals.push({
        member_id: person.member_id,
        proposal_id: proposed.payload.id,
        window_ends_at: person.window_ends_at,
      });
    }

    this.recordAudit({
      type: "rec_letter_channel.swept",
      actor,
      details: {
        channel,
        deadline_window_months: adminBotRecLetterChannelWindowMonths,
        invited: invited.length,
        removals_proposed: removalProposals.length,
        skipped: skipped.length,
      },
    });
    return {
      ok: true,
      status: 200,
      payload: { channel, invited, removal_proposals: removalProposals, skipped },
    };
  }

  /**
   * The after-deadline "did your letter go in?" mail to each student; see
   * service.rec-letter-overdue.ts. Another letter sweep, but the one addressed to the requester,
   * so `config` (from the host environment at the route) keeps it off until it is turned on.
   */
  async sweepRecLetterOverdueConfirmations(
    actor: string,
    config: RecLetterOverdueConfig,
    options: { nowIso?: string; dryRun?: boolean } = {},
  ): Promise<AdminBotServiceResponse<RecLetterOverdueSweepResult>> {
    return await sweepRecLetterOverdueConfirmations(
      {
        store: this.store,
        createProposal: (proposal) => this.createProposal(proposal),
        execute: (actionId, request) => this.execute(actionId, request),
        recordAudit: (event) => this.recordAudit(event),
        portalUrl: resolveAdminBotControlUiUrl(),
      },
      actor,
      config,
      options,
    );
  }

  /**
   * The head professor's daily escalation digest; see service.professor-digest.ts.
   *
   * Another exception to the never-chase-the-PI rule below, on the same terms: her own queues,
   * addressed to her desk by its own action type. `config` comes from the host environment at the
   * route, so the service holds no env reads of its own.
   */
  async sweepProfessorDigest(
    actor: string,
    config: ProfessorDigestConfig,
    options: { nowIso?: string; dryRun?: boolean } = {},
  ): Promise<AdminBotServiceResponse<ProfessorDigestSweepResult>> {
    return await sweepProfessorDigest(
      {
        store: this.store,
        headProfessorMemberId: () => this.headProfessorMemberId(),
        piReviewQueue: () => {
          const queue = this.listPiReviewQueue();
          return queue.ok ? queue.payload.papers : [];
        },
        escalatedMembers: () => {
          const escalated = this.listEscalatedNudges();
          return escalated.ok ? escalated.payload.members : [];
        },
        createProposal: (proposal) => this.createProposal(proposal),
        execute: (actionId, request) => this.execute(actionId, request),
        recordAudit: (event) => this.recordAudit(event),
        portalUrl: resolveAdminBotControlUiUrl(),
      },
      actor,
      config,
      options,
    );
  }

  /** The lab manager's weekly update on unanswered reminders; see service.pending-update.ts. */
  async sweepPendingUpdate(
    actor: string,
    config: PendingUpdateConfig,
    options: { nowIso?: string; dryRun?: boolean } = {},
  ): Promise<AdminBotServiceResponse<PendingUpdateSweepResult>> {
    return await sweepPendingUpdate(
      {
        store: this.store,
        labManagerMemberId: this.resolveSettings().lab_manager_member_id?.trim(),
        headProfessorMemberId: this.headProfessorMemberId(),
        openPaperItems: (now) => this.openPaperItems(now),
        profileTitles: RESOLVED_PROFILE_NOTIFICATION_TITLES,
        evidenceTitle: EVIDENCE_NUDGE_TITLE,
        // Named by role rather than swept from a list, so the nudge list does not apply to them.
        sendMemberNudge: (request) =>
          this.sendMemberNudge(request, actor, {
            dedupePortalNotification: true,
            ignoreNudgeList: true,
          }),
        recordAudit: (event) => this.recordAudit(event),
      },
      actor,
      config,
      options,
    );
  }

  /** What every live paper still owes and who is asked for it, whether or not a nudge is due. */
  private openPaperItems(now: Date) {
    return this.withPaperTables(() =>
      this.store
        .listPapers()
        .filter((paper) => !isPaperDormant(paper, now) && !isPaperClosed(paper))
        .flatMap((paper) =>
          actionablePaperSlots(
            paper,
            this.paperRows().listPaperSlots(paper.id),
            now,
            this.paperRows().listSocialDrafts(paper.id),
          ).map((item) => ({
            paper,
            item,
            memberIds: this.resolvePaperSlotOwner(paper, item.owner),
          })),
        ),
    );
  }

  /**
   * The head professor and the address a signature notice goes to, or the 409 that says why not.
   * Read off the roster and the setting only: nothing about who is mailed comes from a caller.
   */
  private resolveSignatureNoticeRecipient():
    | { ok: true; headProfessorId: string; name: string; recipient: string }
    | { ok: false; error: AdminBotServiceResponse<never> } {
    const headProfessorId = this.resolveSettings().head_professor_member_id?.trim();
    const headProfessor = headProfessorId ? this.store.getLabMember(headProfessorId) : undefined;
    if (!headProfessorId || !headProfessor) {
      return {
        ok: false,
        error: serviceError(409, "no head professor is configured to hear about urgent signatures"),
      };
    }
    const recipient = headProfessor.email?.trim();
    if (!recipient) {
      return {
        ok: false,
        error: serviceError(409, `${headProfessor.name} has no email address on the roster`),
      };
    }
    return { ok: true, headProfessorId, name: headProfessor.name, recipient };
  }

  /**
   * Mail one notice for these requests through the normal proposal and email executor, then stamp
   * the say-once ledger for each. A failed send stamps nothing, so the next run tries again.
   */
  private async sendSignatureNotice(
    due: readonly StoredSignatureDue[],
    to: { headProfessorId: string; name: string; recipient: string },
    notice: { subject: string; body: string },
    nowIso: string,
  ): Promise<AdminBotServiceResponse<{ proposal_id: string }>> {
    const proposed = this.createProposal({
      type: "logistics.urgent_signature_notice",
      summary:
        due.length === 1 && due[0]
          ? `Tell ${to.name}: ${due[0].member_name}'s signature request is due ${due[0].deadline_at.slice(0, 10)}`
          : `Tell ${to.name}: ${due.length} signature requests are due soon`,
      target: { service: "email", channel: "email", target: to.recipient },
      proposed_payload: { to: to.recipient, subject: notice.subject, body: notice.body },
      undo_plan: "Send an email follow-up correcting or retracting the notice.",
    });
    if (!proposed.ok) {
      return serviceError(proposed.status, proposed.error.message);
    }
    const executed = await this.execute(proposed.payload.id, { dry_run: false });
    if (!executed.ok) {
      return serviceError(502, `could not email the signature notice: ${executed.error.message}`);
    }
    for (const entry of due) {
      this.markNudgeSaid(
        "urgent_signature",
        storedSignatureLedgerSubject(entry),
        to.headProfessorId,
        nowIso,
      );
    }
    return { ok: true, status: 200, payload: { proposal_id: proposed.payload.id } };
  }

  /**
   * Mail the head professor one signature request the moment it is filed, when its deadline is
   * inside the urgent window (default three days, ADMINBOT_URGENT_SIGNATURE_DAYS).
   *
   * Not batched and not gated on a daily pass. It is said once per request per deadline, so
   * pressing the form's button twice, or the sweep running afterwards, does not mail twice.
   * Returns `notified: false` for a request that is not urgent, not a signature request, already
   * settled, or already said. Only the requester may trigger it for their own request. The caller
   * has already filed the request, so a failure here is reported to it, never allowed to undo it.
   */
  async notifyUrgentSignatureRequest(
    memberId: string,
    requestId: string,
    options: { nowIso?: string; leadDays?: number } = {},
  ): Promise<AdminBotServiceResponse<{ notified: boolean; recipient?: string }>> {
    const request = this.store.getLogisticsRequest(requestId);
    if (!request || request.member_id !== memberId) {
      return serviceError(404, `unknown logistics request ${requestId}`);
    }
    const now = options.nowIso ? new Date(options.nowIso) : new Date();
    const ledger = this.nudgeLedgerIndex();
    const due = storedSignaturesDue(
      [request],
      now,
      options.leadDays ?? resolveUrgentSignatureLeadDays(),
    ).filter(
      (entry) =>
        !this.hasNudgeBeenSaid(ledger, "urgent_signature", storedSignatureLedgerSubject(entry)),
    );
    if (!due.length) {
      return { ok: true, status: 200, payload: { notified: false } };
    }
    const to = this.resolveSignatureNoticeRecipient();
    if (!to.ok) {
      return to.error;
    }
    const sent = await this.sendSignatureNotice(
      due,
      to,
      storedSignatureNotice(due, resolveAdminBotControlUiUrl()),
      now.toISOString(),
    );
    if (!sent.ok) {
      return sent;
    }
    this.recordAudit({
      type: "urgent_signature.notified",
      actor: memberId,
      details: {
        to: to.recipient,
        request_id: requestId,
        deadline_at: due[0]?.deadline_at,
        days_until: due[0]?.days_until,
        proposal_id: sent.payload.proposal_id,
      },
    });
    return { ok: true, status: 200, payload: { notified: true, recipient: to.recipient } };
  }

  /**
   * Mail the head professor every open signature request already on file that is due inside the
   * urgent window: the catch-up for requests filed before the filing-time notice, and the on-demand
   * path behind `POST /logistics/urgent-signatures/run`.
   *
   * Previews by default: `dryRun` returns the recipient, subject and body without sending or
   * stamping anything. A live run is one mail however many requests are due, said once per request
   * per deadline, so running it twice does not mail twice.
   */
  async sweepStoredSignatureRequests(
    actor: string,
    options: { nowIso?: string; dryRun?: boolean; leadDays?: number } = {},
  ): Promise<
    AdminBotServiceResponse<{
      dry_run: boolean;
      recipient?: string;
      subject?: string;
      body?: string;
      notified: Array<{
        request_id: string;
        member_name: string;
        deadline_at: string;
        days_until: number;
      }>;
    }>
  > {
    const now = options.nowIso ? new Date(options.nowIso) : new Date();
    const dryRun = options.dryRun ?? true;
    const ledger = this.nudgeLedgerIndex();
    const due = storedSignaturesDue(
      this.store.listLogisticsRequests(),
      now,
      options.leadDays ?? resolveUrgentSignatureLeadDays(),
    ).filter(
      (entry) =>
        !this.hasNudgeBeenSaid(ledger, "urgent_signature", storedSignatureLedgerSubject(entry)),
    );
    if (!due.length) {
      return { ok: true, status: 200, payload: { dry_run: dryRun, notified: [] } };
    }
    // Resolved after the window, so a deployment with no head professor is only an error on a day
    // there was something to say.
    const to = this.resolveSignatureNoticeRecipient();
    if (!to.ok) {
      return to.error;
    }
    const notice = storedSignatureNotice(due, resolveAdminBotControlUiUrl());
    const notified = due.map((entry) => ({
      request_id: entry.request_id,
      member_name: entry.member_name,
      deadline_at: entry.deadline_at,
      days_until: entry.days_until,
    }));
    const preview = {
      recipient: to.recipient,
      subject: notice.subject,
      body: notice.body,
      notified,
    };
    if (dryRun) {
      return { ok: true, status: 200, payload: { dry_run: true, ...preview } };
    }
    const sent = await this.sendSignatureNotice(due, to, notice, now.toISOString());
    if (!sent.ok) {
      return sent;
    }
    this.recordAudit({
      type: "urgent_signature.swept",
      actor,
      details: { to: to.recipient, requests: due.length, proposal_id: sent.payload.proposal_id },
    });
    return { ok: true, status: 200, payload: { dry_run: false, ...preview } };
  }

  /**
   * Mail the head professor the letters that come due in the next three days.
   *
   * The one thing AdminBot sends the head professor, and the exception is deliberate. Every nudge
   * pipeline refuses that address -- see `sendMemberNudge` -- because the lab does not chase its
   * PI: the escalation path runs *towards* her, so a sweep that messaged her would be the lab
   * nagging the person the nagging is supposed to reach. This is the other direction. It is her
   * own queue, about work only she can do, on a date her members chose; the desk it repeats is the
   * rec-letter list on My Desk, which she has to be looking at to see.
   *
   * Its own action type rather than a member nudge for exactly that reason, so the refusal above
   * stays absolute and this mail is a row an audit can find by name.
   *
   * One mail per pass however many letters are due, and said once per request per deadline. A
   * school date that moves re-arms it against the new date, because the ledger subject carries the
   * deadline; re-saving the same request does not.
   */
  async sweepRecLetterReminders(
    actor: string,
    options: { nowIso?: string; dryRun?: boolean; withinDays?: number } = {},
  ): Promise<
    AdminBotServiceResponse<{
      recipient?: string;
      cc?: string[];
      dry_run?: true;
      subject?: string;
      body?: string;
      reminded: Array<{
        request_id: string;
        member_id: string;
        member_name: string;
        deadline_at: string;
        days_until: number;
        tier: RecLetterReminderTier;
        schools: string[];
      }>;
    }>
  > {
    if (
      options.withinDays !== undefined &&
      (!Number.isInteger(options.withinDays) ||
        options.withinDays < 1 ||
        options.withinDays > adminBotRecLetterReminderMaxWithinDays)
    ) {
      return serviceError(
        400,
        `within_days must be a whole number from 1 to ${adminBotRecLetterReminderMaxWithinDays}`,
      );
    }
    const now = options.nowIso ? new Date(options.nowIso) : new Date();
    const nowIso = now.toISOString();
    const ledger = this.nudgeLedgerIndex();
    const due = recLetterRemindersDue(
      this.store.listLogisticsRequests(),
      now,
      adminBotRecLetterReminderLeadDays,
      { withinDays: options.withinDays },
    ).filter(
      (entry) =>
        !this.hasNudgeBeenSaid(
          ledger,
          "rec_letter_reminder",
          recLetterReminderLedgerSubject(entry),
        ),
    );
    if (!due.length) {
      // Quiet when nothing is close: a pass that mailed "no letters are due" every morning is a
      // pass that teaches its one reader to filter it.
      return { ok: true, status: 200, payload: { reminded: [] } };
    }

    // Resolved after the window rather than before it, so a deployment that has not named a head
    // professor is only an error on a morning when there was something to say.
    const headProfessorId = this.resolveSettings().head_professor_member_id?.trim();
    if (!headProfessorId) {
      return serviceError(409, "no head professor is configured to remind about letter deadlines");
    }
    const headProfessor = this.store.getLabMember(headProfessorId);
    if (!headProfessor) {
      return serviceError(409, "the configured head professor is not on the roster");
    }
    const recipient = headProfessor.email?.trim();
    // Fail closed rather than guessing at an address: a reminder sent to the wrong inbox is a
    // letter nobody writes, and the roster is the only place this address is allowed to come from.
    if (!recipient) {
      return serviceError(
        409,
        `${headProfessor.name} has no email address on the roster, so the letter reminder cannot be sent`,
      );
    }

    // Extra inboxes from settings (a letters desk the head professor names, for one). Never the
    // main address twice.
    const cc = [
      ...new Set(
        (this.resolveSettings().rec_letter_reminder_cc_emails ?? [])
          .map((address) => address.trim())
          .filter((address) => address && address.toLowerCase() !== recipient.toLowerCase()),
      ),
    ];
    const subject = recLetterReminderSubject(due);
    const body = recLetterReminderBody(due, resolveAdminBotControlUiUrl(), {
      recipientName: headProfessor.name,
    });
    const reminded = due.map((entry) => ({
      request_id: entry.request_id,
      member_id: entry.member_id,
      member_name: entry.member_name,
      deadline_at: entry.deadline_at,
      days_until: entry.days_until,
      tier: entry.tier,
      schools: entry.schools,
    }));
    if (options.dryRun) {
      // The mail as it would go, with nothing sent and nothing stamped.
      return {
        ok: true,
        status: 200,
        payload: {
          recipient,
          ...(cc.length ? { cc } : {}),
          dry_run: true,
          subject,
          body,
          reminded,
        },
      };
    }

    const proposed = this.createProposal({
      type: "logistics.rec_letter_reminder",
      summary:
        due.length === 1
          ? `Remind ${headProfessor.name}: ${due[0]?.member_name}'s letter is due ${due[0]?.deadline_label ?? due[0]?.deadline_at.slice(0, 10)}`
          : `Remind ${headProfessor.name} of ${due.length} upcoming letter deadlines`,
      target: { service: "email", channel: "email", target: recipient },
      proposed_payload: {
        to: recipient,
        ...(cc.length ? { cc } : {}),
        subject,
        body,
      },
      undo_plan: "Send an email follow-up correcting or retracting the reminder.",
    });
    if (!proposed.ok) {
      return serviceError(proposed.status, proposed.error.message);
    }
    const executed = await this.execute(proposed.payload.id, { dry_run: false });
    if (!executed.ok) {
      // Unstamped on purpose, unlike the say-once sweeps that announce an event: the window is
      // open until the deadline, so a send that failed this morning is worth trying again tomorrow while
      // the letter is still worth writing. A reader who gets it twice has lost less than one who
      // never gets it.
      return serviceError(502, `could not email the letter reminder: ${executed.error.message}`);
    }
    for (const entry of due) {
      this.markNudgeSaid(
        "rec_letter_reminder",
        recLetterReminderLedgerSubject(entry),
        headProfessorId,
        nowIso,
      );
    }
    this.recordAudit({
      type: "rec_letter_reminders.swept",
      actor,
      details: {
        to: recipient,
        ...(cc.length ? { cc } : {}),
        lead_days: adminBotRecLetterReminderLeadDays,
        reminded: due.length,
        final: due.filter((entry) => entry.tier === "final").length,
        week: due.filter((entry) => entry.tier === "week").length,
        ...(options.withinDays !== undefined ? { within_days: options.withinDays } : {}),
        proposal_id: proposed.payload.id,
      },
    });
    return {
      ok: true,
      status: 200,
      payload: { recipient, ...(cc.length ? { cc } : {}), reminded },
    };
  }

  /**
   * Which project channel each collaborator is owed, from the papers they are on.
   *
   * The channel name comes from the project's alias -- the short name a person chose when the
   * project was created -- so `proj-cais` is knowable from the record without asking Slack what
   * exists. A paper with no alias is skipped rather than guessed at: a channel named from a slugged
   * title would be long, ugly, and wrong the moment the title changed.
   *
   * Who is owed one is the access matrix's `project_channel` row: the external subgroups the lab
   * chats to about a specific project. Full members are not enumerated here -- the row is from the
   * external-collaborator design sheet, and they are in project channels by other means.
   */
  projectChannelRoster(): Array<{
    channel: string;
    paper_id: string;
    paper_title: string;
    members: Array<{ member_id: string; member_name: string; slack_user_id: string }>;
    skipped: AdminBotMemberNudgeSkip[];
  }> {
    const owed = new Set(
      adminBotExternalCollaboratorSubgroups.filter((subgroup) =>
        collaboratorSubgroupAccess(subgroup).some(
          (grant) => grant.item === PROJECT_CHANNEL_ACCESS_ITEM,
        ),
      ),
    );
    const rows: Array<{
      channel: string;
      paper_id: string;
      paper_title: string;
      members: Array<{ member_id: string; member_name: string; slack_user_id: string }>;
      skipped: AdminBotMemberNudgeSkip[];
    }> = [];
    for (const paper of this.store.listPapers()) {
      const alias = adminBotNormalizePaperAlias(paper.alias);
      if (!alias) {
        continue;
      }
      const members: Array<{
        member_id: string;
        member_name: string;
        slack_user_id: string;
      }> = [];
      const skipped: AdminBotMemberNudgeSkip[] = [];
      const seen = new Set<string>();
      for (const link of paper.author_links ?? []) {
        const memberId = link.member_id?.trim();
        if (!memberId || seen.has(memberId)) {
          continue;
        }
        seen.add(memberId);
        const member = this.store.getLabMember(memberId);
        if (!member) {
          continue;
        }
        const subgroup = member.collaborator_subgroup;
        if (!subgroup || !owed.has(subgroup)) {
          continue;
        }
        // Alumni are not chased into a project's room, for the same reason they are not chased
        // anywhere else: having left outranks having coauthored.
        if (adminBotIsAlumniMember(member)) {
          continue;
        }
        if (!member.slack_user_id?.trim()) {
          skipped.push({ member_id: memberId, reason: "member has no slack_user_id" });
          continue;
        }
        members.push({
          member_id: memberId,
          member_name: member.name,
          slack_user_id: member.slack_user_id.trim(),
        });
      }
      if (members.length === 0 && skipped.length === 0) {
        // Nothing to open a channel for. A project whose only collaborators are full members does
        // not need one created on their behalf.
        continue;
      }
      rows.push({
        channel: adminBotProjectChannelName(alias),
        paper_id: paper.id,
        paper_title: paper.title,
        members: members.toSorted((left, right) =>
          left.member_name.localeCompare(right.member_name),
        ),
        skipped,
      });
    }
    return rows.toSorted((left, right) => left.channel.localeCompare(right.channel));
  }

  /**
   * Open each project's channel and put its collaborators in it.
   *
   * The create runs first and every time, because Slack's own `name_taken` is what tells us the
   * channel already exists -- there is no channel directory to consult, and asking Slack to ensure
   * a name exists is cheaper and more honest than keeping a second list of what we think does.
   */
  async syncProjectChannels(actor: string): Promise<
    AdminBotServiceResponse<{
      channels: Array<{ channel: string; paper_id: string; invited: string[] }>;
      skipped: AdminBotMemberNudgeSkip[];
    }>
  > {
    const roster = this.projectChannelRoster();
    const channels: Array<{ channel: string; paper_id: string; invited: string[] }> = [];
    const skipped: AdminBotMemberNudgeSkip[] = [];

    for (const row of roster) {
      skipped.push(...row.skipped);
      const created = this.createProposal({
        type: "slack.create_channel",
        summary: `Open #${row.channel} for ${row.paper_title}`,
        target: { service: "slack", channel: "slack", target: row.channel },
        proposed_payload: { name: row.channel },
        undo_plan: "Archive the channel in Slack.",
      });
      if (!created.ok) {
        skipped.push({ member_id: row.paper_id, reason: created.error.message });
        continue;
      }
      const opened = await this.execute(created.payload.id, { dry_run: false });
      if (!opened.ok) {
        // Without the room there is nowhere to invite anyone, so this paper is left for the next
        // run rather than half-done.
        skipped.push({ member_id: row.paper_id, reason: opened.error.message });
        continue;
      }
      const invited: string[] = [];
      for (const member of row.members) {
        const proposed = this.createProposal({
          type: "slack.invite_to_channel",
          summary: `Add ${member.member_name} to #${row.channel} (${row.paper_title})`,
          target: {
            service: "slack",
            channel: "slack",
            target: row.channel,
            recipientMemberId: member.member_id,
          },
          proposed_payload: { channel: row.channel, user_id: member.slack_user_id },
          undo_plan: "Leave the channel, or have an admin remove the member from it.",
        });
        if (!proposed.ok) {
          skipped.push({ member_id: member.member_id, reason: proposed.error.message });
          continue;
        }
        const executed = await this.execute(proposed.payload.id, { dry_run: false });
        if (!executed.ok) {
          skipped.push({ member_id: member.member_id, reason: executed.error.message });
          continue;
        }
        invited.push(member.member_id);
      }
      channels.push({ channel: row.channel, paper_id: row.paper_id, invited });
    }

    this.recordAudit({
      type: "project_channels.swept",
      actor,
      details: {
        channels: channels.length,
        invited: channels.reduce((total, row) => total + row.invited.length, 0),
        skipped: skipped.length,
      },
    });
    return { ok: true, status: 200, payload: { channels, skipped } };
  }

  /**
   * Open (or reopen) one project channel on an admin's request, without the roster sweep.
   *
   * The sweep also invites every owed collaborator on every paper; an admin clearing a
   * "channel missing" alert wants the room and nothing else. Same `slack.create_channel` action and
   * same proj- guard in the connector, so this widens who can ask, not what can be opened.
   */
  async openProjectChannel(
    rawName: string,
    actor: string,
  ): Promise<AdminBotServiceResponse<{ channel: string; proposal_id: string }>> {
    const name = rawName.trim().replace(/^#/u, "").toLowerCase();
    if (!/^proj-[a-z0-9][a-z0-9-]*$/u.test(name)) {
      return {
        ok: false,
        status: 400,
        error: { message: "only proj-<alias> channels can be opened here" },
      };
    }
    const created = this.createProposal({
      type: "slack.create_channel",
      summary: `Open #${name} (requested by an admin)`,
      target: { service: "slack", channel: "slack", target: name },
      proposed_payload: { name },
      undo_plan: "Archive the channel in Slack.",
    });
    if (!created.ok) {
      return created;
    }
    const opened = await this.execute(created.payload.id, { dry_run: false });
    if (!opened.ok) {
      return opened;
    }
    this.recordAudit({
      type: "project_channel.opened",
      actor,
      action_id: created.payload.id,
      details: { channel: name },
    });
    return { ok: true, status: 200, payload: { channel: name, proposal_id: created.payload.id } };
  }

  /**
   * Who belongs in which topic channel, given the channels Slack actually has.
   *
   * The channel list is passed in rather than read here: the service has no Slack client, and the
   * lab decides its topics by opening channels, so the list is a fact to be supplied rather than a
   * decision to be made. Who matches is still computed here, from the member's stated interests and
   * the projects they are on -- see matchTopicChannels for why the rule is a conservative one.
   */
  topicChannelRoster(channels: readonly string[]): Array<{
    member_id: string;
    member_name: string;
    slack_user_id: string;
    channels: string[];
  }> {
    const owedBy = new Map<AdminBotExternalCollaboratorSubgroup, Set<string>>();
    for (const subgroup of adminBotExternalCollaboratorSubgroups) {
      const granted = new Set(
        collaboratorSubgroupAccess(subgroup)
          .map((grant) => grant.item)
          .filter((item) => item === "discussion_channel" || item === "weekly_meeting"),
      );
      owedBy.set(subgroup, granted);
    }
    const papers = this.store.listPapers();
    const rows: Array<{
      member_id: string;
      member_name: string;
      slack_user_id: string;
      channels: string[];
    }> = [];
    for (const member of this.store.listLabMembers()) {
      if (adminBotIsAlumniMember(member)) {
        continue;
      }
      const slack = member.slack_user_id?.trim();
      if (!slack) {
        continue;
      }
      const granted = member.collaborator_subgroup
        ? (owedBy.get(member.collaborator_subgroup) ?? new Set<string>())
        : new Set<string>();
      const prefixes: AdminBotTopicChannelPrefix[] = [];
      if (granted.has("discussion_channel")) {
        prefixes.push("discussion");
      }
      // The weekly-meeting row also carries the Wednesday calendar invite. Only its Slack half is
      // acted on here; the calendar half is a separate connector path and is not wired yet.
      if (granted.has("weekly_meeting")) {
        prefixes.push("meeting");
      }
      if (prefixes.length === 0) {
        continue;
      }
      const matched = prefixes.flatMap((prefix) =>
        matchTopicChannels({ member, papers, channels, prefix }),
      );
      if (matched.length === 0) {
        continue;
      }
      rows.push({
        member_id: member.id,
        member_name: member.name,
        slack_user_id: slack,
        channels: [...new Set(matched)].toSorted((left, right) => left.localeCompare(right)),
      });
    }
    return rows.toSorted((left, right) => left.member_name.localeCompare(right.member_name));
  }

  /**
   * Invite each collaborator into the topic channels they match.
   *
   * Idempotent through Slack rather than through a ledger: already_in_channel is success, so a
   * member who is already there costs one API call and changes nothing. That is what makes it safe
   * to run daily against a matcher whose answer can change when somebody edits their interests.
   */
  async syncTopicChannels(
    actor: string,
    channels: readonly string[],
  ): Promise<
    AdminBotServiceResponse<{
      invited: Array<{ member_id: string; channel: string }>;
      skipped: AdminBotMemberNudgeSkip[];
    }>
  > {
    const known = channels
      .map((channel) => channel.trim().replace(/^#/u, "").toLowerCase())
      .filter((channel) => topicOfChannel(channel));
    const invited: Array<{ member_id: string; channel: string }> = [];
    const skipped: AdminBotMemberNudgeSkip[] = [];

    for (const row of this.topicChannelRoster(known)) {
      for (const channel of row.channels) {
        const proposed = this.createProposal({
          type: "slack.invite_to_channel",
          summary: `Add ${row.member_name} to #${channel} (topic match)`,
          target: {
            service: "slack",
            channel: "slack",
            target: channel,
            recipientMemberId: row.member_id,
          },
          proposed_payload: { channel, user_id: row.slack_user_id },
          undo_plan: "Leave the channel, or have an admin remove the member from it.",
        });
        if (!proposed.ok) {
          skipped.push({ member_id: row.member_id, reason: proposed.error.message });
          continue;
        }
        const executed = await this.execute(proposed.payload.id, { dry_run: false });
        if (!executed.ok) {
          skipped.push({ member_id: row.member_id, reason: executed.error.message });
          continue;
        }
        invited.push({ member_id: row.member_id, channel });
      }
    }

    this.recordAudit({
      type: "topic_channels.swept",
      actor,
      details: {
        channels_offered: known.length,
        invited: invited.length,
        skipped: skipped.length,
      },
    });
    return { ok: true, status: 200, payload: { invited, skipped } };
  }

  /**
   * Put the people in each #meeting-xxx channel on that meeting's Wednesday invite.
   *
   * A channel sweep rather than a topic match: whoever is actually in the room is who attends, which
   * is a fact the lab has already curated by adding them. The topic matcher decides who gets *into*
   * the channel; this follows the channel, so somebody added by hand is picked up too and somebody
   * who left the channel is not re-invited.
   *
   * The explicit Calendar address takes priority, followed by the account address and saved
   * correspondence address. Members with no usable saved address are reported, never guessed.
   *
   * Attendees are added, never removed. Leaving a recurring meeting is the attendee's own decision
   * and a sweep that undid it every night would be the lab overruling them once a day.
   */
  async syncThemedMeetingInvites(
    actor: string,
    params: {
      meetings: ReadonlyArray<{ event_id: string; summary: string }>;
      channels: ReadonlyArray<{ channel: string; slack_user_ids: readonly string[] }>;
      calendarId: string;
    },
  ): Promise<
    AdminBotServiceResponse<{
      invited: Array<{ event_id: string; channel: string; attendees: string[] }>;
      skipped: AdminBotMemberNudgeSkip[];
    }>
  > {
    const bySlack = new Map<string, AdminBotLabMember>();
    const members = this.store.listLabMembers();
    const ineligible =
      params.calendarId === resolveLabCalendar().id
        ? ineligibleCalendarEmails(members)
        : new Set<string>();
    for (const member of members) {
      const slack = member.slack_user_id?.trim();
      if (slack) {
        bySlack.set(slack, member);
      }
    }
    const invited: Array<{ event_id: string; channel: string; attendees: string[] }> = [];
    const skipped: AdminBotMemberNudgeSkip[] = [];

    for (const row of params.channels) {
      // Whichever family the channel is from: #meeting-xxx against a "Theme:" event, #proj-xxx
      // against a "Proj:" one. One sweep covers both because the decision is identical either way
      // -- the channel is the lab's own statement of who is on this work.
      const meetings = matchMeetingsForChannel(row.channel, params.meetings);
      if (meetings.length === 0) {
        continue;
      }
      if (meetings.length > 1) {
        // Two events answering to one channel is a calendar the lab should look at, not something
        // to resolve by picking the first.
        skipped.push({
          member_id: row.channel,
          reason: `matches ${meetings.length} themed meetings: ${meetings.map((m) => m.summary).join("; ")}`,
        });
        continue;
      }
      const attendees: string[] = [];
      for (const slackId of new Set(row.slack_user_ids)) {
        const member = bySlack.get(slackId.trim());
        if (!member) {
          // Somebody in the channel who is not on the roster -- a guest, or the bot itself. Not an
          // error, and not somebody the lab has an address for.
          continue;
        }
        if (adminBotIsAlumniMember(member)) {
          continue;
        }
        const email = adminBotCalendarEmail(member);
        if (!email) {
          skipped.push({
            member_id: member.id,
            reason: "member has no usable calendar or contact email",
          });
          continue;
        }
        if (
          isRestrictedCalendarEvent(meetings[0]?.event_id) &&
          ineligible.has(email.trim().toLowerCase())
        ) {
          skipped.push({
            member_id: member.id,
            reason: "member is not eligible for lab calendar invitations",
          });
          continue;
        }
        attendees.push(email);
      }
      if (attendees.length === 0) {
        continue;
      }
      const meeting = meetings[0] as { event_id: string; summary: string };
      const proposed = this.createProposal({
        type: "calendar.add_attendees",
        summary: `Add ${attendees.length} from #${row.channel} to ${meeting.summary}`,
        target: { service: "calendar", channel: "calendar", target: meeting.event_id },
        proposed_payload: {
          calendar_id: params.calendarId,
          event_id: meeting.event_id,
          attendees: [...new Set(attendees)].toSorted(),
        },
        undo_plan: "Remove the attendees with calendar.remove_attendees.",
      });
      if (!proposed.ok) {
        skipped.push({ member_id: row.channel, reason: proposed.error.message });
        continue;
      }
      invited.push({
        event_id: meeting.event_id,
        channel: row.channel,
        attendees: [...new Set(attendees)].toSorted(),
      });
    }

    this.recordAudit({
      type: "themed_meeting_invites.swept",
      actor,
      details: {
        meetings: params.meetings?.length ?? 0,
        proposed: invited.length,
        skipped: skipped.length,
      },
    });
    return { ok: true, status: 200, payload: { invited, skipped } };
  }

  async syncCityChannels(
    actor: string,
    options: { nowIso?: string } = {},
  ): Promise<
    AdminBotServiceResponse<{
      groups: Array<{ channel: string; place: string; members: number }>;
      invited: Array<{ member_id: string; channel: string }>;
      skipped: AdminBotMemberNudgeSkip[];
    }>
  > {
    const nowIso = options.nowIso ?? new Date().toISOString();
    const plan = cityChannelPlan(this.store.listLabMembers());
    const invited: Array<{ member_id: string; channel: string }> = [];
    const skipped: AdminBotMemberNudgeSkip[] = [...plan.skipped];

    for (const invite of plan.invites) {
      const member = this.store.getLabMember(invite.member_id);
      if (!member) {
        continue;
      }
      const proposed = this.createProposal({
        type: "slack.invite_to_channel",
        summary: `Add ${invite.member_name} to #${invite.channel} (${invite.place_label})`,
        target: {
          service: "slack",
          channel: "slack",
          target: invite.channel,
          recipientMemberId: invite.member_id,
        },
        proposed_payload: {
          channel: invite.channel,
          user_id: invite.slack_user_id,
        },
        undo_plan: "Leave the channel, or have an admin remove the member from it.",
      });
      // Stamped before the send, and left stamped either way. See the header. The channel is
      // recorded alongside the time so a later move to another city is still offered its own
      // channel, while this one is never offered twice.
      const offered = member.city_channels_invited ?? [];
      this.store.saveLabMember({
        ...member,
        city_channel_invited_at: nowIso,
        city_channels_invited: offered.includes(invite.channel)
          ? offered
          : [...offered, invite.channel],
        updated_at: nowIso,
      });
      if (!proposed.ok) {
        skipped.push({ member_id: invite.member_id, reason: proposed.error.message });
        continue;
      }
      const executed = await this.execute(proposed.payload.id, { dry_run: false });
      if (!executed.ok) {
        skipped.push({ member_id: invite.member_id, reason: executed.error.message });
        continue;
      }
      invited.push({ member_id: invite.member_id, channel: invite.channel });
      await this.sendMemberNudge(
        {
          channel: "slack",
          recipient_member_ids: [invite.member_id],
          message: buildCityChannelMessage(invite),
          optional: true,
          kind: "nudge",
          title: `Added to #${invite.channel}`,
          tab: "adminbotMembers",
        },
        actor,
      );
    }

    this.recordAudit({
      type: "city_channels.synced",
      actor,
      details: {
        minimum_members: adminBotCityChannelMinimumMembers,
        groups: plan.groups.length,
        invited: invited.length,
        skipped: skipped.length,
      },
    });
    return {
      ok: true,
      status: 200,
      payload: {
        groups: plan.groups.map((group) => ({
          channel: group.channel,
          place: group.place.label,
          members: group.members.length,
        })),
        invited,
        skipped,
      },
    };
  }

  /**
   * Every member's most recent onboarding welcome, by member id.
   *
   * Read off `onboarding.guide_sent` rather than a queue table, the same way the alumni Slack
   * invitation reads it: the send already records who was written to and when, and a second store
   * to keep in step with it would only be a way for the two to disagree.
   *
   * Matched on the address the guide actually went to, across every field a member may carry one
   * on -- a welcome is routinely sent to the correspondence address while the roster is keyed by
   * the institutional one. A recipient the roster cannot name is skipped rather than guessed at.
   */
  private latestOnboardingWelcomeByMember(): Map<string, string> {
    const byAddress = new Map<string, string>();
    for (const member of this.store.listLabMembers()) {
      for (const address of [member.email, member.correspondence_email, member.calendar_email]) {
        const key = address?.trim().toLowerCase();
        if (key) {
          byAddress.set(key, member.id);
        }
      }
    }
    const latest = new Map<string, string>();
    for (const event of this.store.listAuditEvents()) {
      if (event.type !== "onboarding.guide_sent") {
        continue;
      }
      const details = event.details as { recipient?: unknown; sent?: unknown } | undefined;
      if (!details || details.sent !== true || typeof details.recipient !== "string") {
        continue;
      }
      const memberId = byAddress.get(details.recipient.trim().toLowerCase());
      if (!memberId) {
        continue;
      }
      // The most recent welcome wins: somebody re-onboarded after a standing change is chased about
      // that cycle, not about the one from their first year.
      const existing = latest.get(memberId);
      if (!existing || event.timestamp > existing) {
        latest.set(memberId, event.timestamp);
      }
    }
    return latest;
  }

  /**
   * When this member last signed in, from whichever record still has it.
   *
   * `last_login_at` is a single field on the roster row and a bulk write can erase it -- it has
   * been erased on this roster -- so an absent one is checked against the login-event table before
   * it is believed. The fallback only runs for members whose field is empty, which is exactly the
   * set about to be chased, so the cost lands where the answer matters.
   */
  private lastLoginOf(member: AdminBotLabMember): string | undefined {
    const stored = member.last_login_at?.trim();
    if (stored) {
      return stored;
    }
    return this.store.listLoginEvents(member.id, 1)[0]?.at;
  }

  /**
   * The disengagement sweep: people who never arrived, and the ladder for people just invited.
   *
   * One pass rather than two crons, because the two rules overlap on exactly the people they are
   * both about. A member welcomed last week has never signed in, so a standing "you have never
   * signed in" reminder and the onboarding ladder would both fire on them, three days apart,
   * saying the same thing in different words. The ladder owns anybody it is still running for and
   * the standing reminder stands aside -- which is a decision the two sweeps can only make
   * together, and is why `planEngagementReminder` takes a `laddered` flag rather than working it
   * out.
   *
   * Who the standing reminder reaches, how often and on which channel comes from the per-group
   * policy (contracts/engagement.ts, overridable in settings), and "quiet" means no sighting on
   * any channel -- a CLI user is not dormant. What no policy reaches: the nudge list, the
   * head professor and do-not-contact members are refused whatever the table says.
   *
   * The policy acts only with `ADMINBOT_ENGAGEMENT_ENFORCE=1` (see engagementEnforced). Off, the
   * pass sends exactly what it did before the policy: the ladder, and the never-signed-in reminder
   * (`dormantChaseDue`) for the ladder's members. The policy is still planned member by member and
   * reported under `preview` -- who would be reminded and who escalated -- so its first live pass is
   * one somebody has already read.
   *
   * Server-computed like the other sweeps -- nothing about who is chased or what is said comes
   * from the caller -- so cron can run it under the service principal.
   */
  async chaseDisengagedMembers(
    actor: string,
    options: {
      nowIso?: string;
      /**
       * How the onboarding ladder runs this pass. Defaults to the current catch-up round.
       *
       * Injectable so the sweep's pace and reach are testable at values other than whichever round
       * is live -- the same reasoning `OnboardingFollowUpPlan` already gives for being a shape
       * rather than the shipped constant's literal type. Ending the round means deleting the
       * default, not rewriting the tests that pin the standing behaviour.
       */
      followUp?: { plan?: OnboardingFollowUpPlan; claimAlreadyEmailed?: boolean };
    } = {},
  ): Promise<
    AdminBotServiceResponse<{
      reminded: Array<{ member_id: string; step: OnboardingFollowUpStep; days?: number }>;
      escalated: Array<{ member_id: string; notifications: number }>;
      /** Members sent their group's standing reminder this pass. */
      dormant: string[];
      /** Members whose standing reminders ran out and went to the professor's desk this pass. */
      dormant_escalated: Array<{ member_id: string; notifications: number }>;
      skipped: AdminBotMemberNudgeSkip[];
      /**
       * Members the email policy could not reach because the address on file is broken. Listed
       * apart from `skipped` because it is the one skip an admin can fix: the roster is wrong.
       */
      flagged: Array<{
        member_id: string;
        address: string;
        problem: "trailing_dot" | "malformed";
      }>;
      /**
       * Active members whose type matches no policy row, so no long-term reminder reaches them.
       * Reported every pass because the gate fails closed for them and only a roster edit helps.
       */
      unclassified: string[];
      /** Whether the engagement policy acted this pass (`ADMINBOT_ENGAGEMENT_ENFORCE`). */
      enforced: boolean;
      /**
       * With the policy off: who its standing reminder would have reached this pass, and who it
       * would have put on the professor's desk. Nothing in it was sent. Absent when it acted.
       */
      preview?: {
        would_remind: Array<{
          member_id: string;
          audience: AdminBotEngagementAudience;
          channel: "slack" | "email";
        }>;
        would_escalate: Array<{ member_id: string; audience: AdminBotEngagementAudience }>;
      };
    }>
  > {
    const now = options.nowIso ? new Date(options.nowIso) : new Date();
    const nowIso = now.toISOString();
    const followUpPlan = options.followUp?.plan ?? ADMINBOT_ONBOARDING_CATCH_UP_ROUND.plan;
    const claimAlreadyEmailed =
      options.followUp?.claimAlreadyEmailed ??
      ADMINBOT_ONBOARDING_CATCH_UP_ROUND.claimAlreadyEmailed;
    const welcomes = this.latestOnboardingWelcomeByMember();
    const ledger = this.nudgeLedgerIndex();
    const reminded: Array<{ member_id: string; step: OnboardingFollowUpStep; days?: number }> = [];
    const escalated: Array<{ member_id: string; notifications: number }> = [];
    const dormant: string[] = [];
    const dormantEscalated: Array<{
      member_id: string;
      notifications: number;
    }> = [];
    const skipped: AdminBotMemberNudgeSkip[] = [];
    const flagged: Array<{
      member_id: string;
      address: string;
      problem: "trailing_dot" | "malformed";
    }> = [];
    const stamps: Array<{ domain: AdminBotNudgeDomain; subjectId: string; memberId: string }> = [];
    const policy = this.engagementPolicy();
    const gateParams = { policy, ledger, now };
    const enforce = this.engagementEnforced();
    const wouldRemind: Array<{
      member_id: string;
      audience: AdminBotEngagementAudience;
      channel: "slack" | "email";
    }> = [];
    const wouldEscalate: Array<{ member_id: string; audience: AdminBotEngagementAudience }> = [];

    for (const member of this.store.listLabMembers()) {
      // Widened for the catch-up round: `adminBotDormantChaseMemberTypes` is `["full"]`, so a
      // member carrying a Test Onboard batch but not the `full` token is outside the ladder
      // entirely -- and those are half the people the round is for.
      const emailed = claimAlreadyEmailed && adminBotHasBeenOnboardEmailed(member);
      const ladderable = isChaseableMember(member) || emailed;
      const audience = adminBotEngagementAudienceOf(member);
      const reminderPolicy = audience ? policy[audience] : undefined;
      if (!ladderable && !reminderPolicy?.enabled) {
        continue;
      }
      const lastLoginAt = this.lastLoginOf(member);
      const lastEditAt = lastSelfEditAt(member);
      const welcomedAt = welcomes.get(member.id);
      let laddered = false;

      if (ladderable && (welcomedAt || emailed)) {
        const entry = ledger.get(`onboarding_followup|${member.id}|${member.id}`);
        const decision = planOnboardingFollowUp({
          ...(welcomedAt ? { welcomedAt } : {}),
          alreadyEmailed: emailed,
          ...(lastLoginAt ? { lastLoginAt } : {}),
          ...(lastEditAt ? { lastSelfEditAt: lastEditAt } : {}),
          // The web-seen and CLI sightings join the ladder with the policy; off, it reads what it
          // always has.
          ...(enforce && member.last_seen_at ? { lastSeenAt: member.last_seen_at } : {}),
          ...(enforce && member.last_cli_at ? { lastCliAt: member.last_cli_at } : {}),
          sentCount: entry?.nudge_count ?? 0,
          ...(entry?.last_nudged_at ? { lastNudgedAt: entry.last_nudged_at } : {}),
          now,
          plan: followUpPlan,
        });
        // "Still running" is due-now or not-yet, but not finished and not engaged: those two mean
        // the ladder has let go, and the standing reminder may take the member back.
        laddered = decision.due || decision.reason === "too_soon";
        if (decision.due && decision.step === "escalate") {
          // Narrowed inside `decision.due` rather than across it: the reminder branch below needs
          // the step to exclude "escalate", and a compound condition does not carry that.
          const raised = this.escalateOnboardingFollowUp(member.id, nowIso);
          escalated.push({ member_id: member.id, notifications: raised });
          stamps.push({
            domain: "onboarding_followup",
            subjectId: member.id,
            memberId: member.id,
          });
        } else if (decision.due && decision.step !== "escalate") {
          // The ladder's asks are onboarding chases, so they share the long-term cycle. Held back
          // without a stamp: the rung stays due, and the first pass the cycle allows sends it.
          // `laddered` stays true either way, so the standing reminder does not step in instead.
          // An untyped member is chased on the fallback cycle (see adminBotEvidenceReminderKinds):
          // the catch-up round exists for people the roster has not typed yet. Off, never held.
          const gate = enforce
            ? this.longTermReminderGate(member, "onboarding_chase", gateParams)
            : ({ allowed: true } as const);
          if (!gate.allowed) {
            if (gate.reason !== "off") {
              skipped.push({ member_id: member.id, reason: longTermReminderSkipReason(gate) });
            }
            continue;
          }
          // Undefined when no welcome was ever recorded -- the message then drops the day count
          // rather than inventing one. See buildOnboardingFollowUpMessage.
          const days = welcomedAt ? daysBetween(welcomedAt, now) : undefined;
          const sent = await this.sendMemberNudge(
            {
              channel: "slack",
              recipient_member_ids: [member.id],
              message: buildOnboardingFollowUpMessage({
                step: decision.step,
                ...(days === undefined ? {} : { days }),
              }),
              kind: "nudge",
              title:
                decision.step === "first_reminder"
                  ? "Your AdminBot account is waiting for you"
                  : "Second reminder: your AdminBot account",
              tab: "myOnboarding",
              // Important, so the escalation pass can see these on the professor's desk. That is
              // the whole shape of this ladder: two asks, then a person.
              important: true,
            },
            actor,
          );
          if (!sent.ok) {
            skipped.push({ member_id: member.id, reason: sent.error.message });
            continue;
          }
          skipped.push(...sent.payload.skipped);
          // Stamped whether or not Slack took it, for the reason chaseOpenOnboarding gives: the
          // notification was filed either way, and a member with no linked Slack must not be
          // re-chased every night because the DM never landed.
          reminded.push({
            member_id: member.id,
            step: decision.step,
            // Omitted rather than zeroed when unknown: a report saying "0 days" would read as
            // "emailed today", which is the opposite of why these people are being chased.
            ...(days === undefined ? {} : { days }),
          });
          stamps.push(
            { domain: "onboarding_followup", subjectId: member.id, memberId: member.id },
            longTermReminderStamp(member.id),
          );
          continue;
        }
      }

      // Planned in both modes: off, this is the preview; on, it is what the pass does.
      const standing =
        audience && reminderPolicy
          ? this.planStandingReminder(member, audience, reminderPolicy, {
              ...gateParams,
              laddered,
              lastLoginAt,
              lastEditAt,
            })
          : undefined;

      if (!enforce) {
        if (audience && reminderPolicy && standing?.decision.due) {
          if (standing.decision.step === "escalate") {
            wouldEscalate.push({ member_id: member.id, audience });
          } else if (standing.gate.allowed) {
            const refusal = this.standingReminderRefusal(member, audience, reminderPolicy);
            if (refusal?.flag) {
              flagged.push(refusal.flag);
            }
            if (!refusal) {
              wouldRemind.push({ member_id: member.id, audience, channel: reminderPolicy.channel });
            }
          }
        }
        // The never-signed-in reminder, exactly as it ran before the policy, on its own ledger
        // domain. Only for the ladder's members: the policy's wider reach is what the flag holds.
        const dormantEntry = ledger.get(`dormant_account|${member.id}|${member.id}`);
        if (
          ladderable &&
          dormantChaseDue({
            ...(lastLoginAt ? { lastLoginAt } : {}),
            ...(dormantEntry?.last_nudged_at ? { lastNudgedAt: dormantEntry.last_nudged_at } : {}),
            now,
            laddered,
          })
        ) {
          const sent = await this.sendMemberNudge(
            {
              channel: "slack",
              recipient_member_ids: [member.id],
              message: buildDormantAccountMessage(),
              kind: "nudge",
              title: "You have never signed in to AdminBot",
              tab: "myOnboarding",
            },
            actor,
          );
          if (!sent.ok) {
            skipped.push({ member_id: member.id, reason: sent.error.message });
            continue;
          }
          skipped.push(...sent.payload.skipped);
          dormant.push(member.id);
          stamps.push(
            { domain: "dormant_account", subjectId: member.id, memberId: member.id },
            // Recorded on the shared clock too, so the cycle has real history behind it on the
            // day the policy is switched on.
            longTermReminderStamp(member.id),
          );
        }
        continue;
      }

      if (!audience || !reminderPolicy || !standing) {
        continue;
      }
      const { decision, gate, engagement, counted } = standing;
      if (decision.reset) {
        // Written before anything is sent so the spell's count restarts even when this pass sends
        // nothing: `stampNudgeLedger` below increments from whatever is stored.
        this.store.saveNudgeLedgerEntry({
          domain: "engagement_reminder",
          subject_id: member.id,
          member_id: member.id,
          last_nudged_at: counted?.last_nudged_at ?? nowIso,
          nudge_count: 0,
          ...(counted?.snoozed_until ? { snoozed_until: counted.snoozed_until } : {}),
        });
      }
      if (!decision.due) {
        continue;
      }
      if (decision.step === "escalate") {
        const raised = this.escalateOnboardingFollowUp(member.id, nowIso);
        dormantEscalated.push({ member_id: member.id, notifications: raised });
        // On its own domain, not the count: the planner reads it to escalate once per spell.
        stamps.push({
          domain: "engagement_escalation",
          subjectId: member.id,
          memberId: member.id,
        });
        continue;
      }
      if (!gate.allowed) {
        skipped.push({ member_id: member.id, reason: longTermReminderSkipReason(gate) });
        continue;
      }
      const refusal = this.standingReminderRefusal(member, audience, reminderPolicy);
      if (refusal) {
        // Not stamped: once the roster is corrected, the next pass reaches them on schedule.
        if (refusal.flag) {
          flagged.push(refusal.flag);
        }
        skipped.push({ member_id: member.id, reason: refusal.reason });
        continue;
      }
      const sent = await this.sendMemberNudge(
        {
          channel: reminderPolicy.channel,
          recipient_member_ids: [member.id],
          message: renderEngagementReminder(reminderPolicy.template, {
            firstName: firstName(member.preferred_name || member.name),
            lastActiveAt: engagement.last_active_at,
          }),
          ...(reminderPolicy.channel === "email" ? { subject: reminderPolicy.subject } : {}),
          kind: "nudge",
          title: reminderPolicy.subject,
          tab: "myOnboarding",
          // Important only where the policy escalates: escalateOnboardingFollowUp lifts important
          // unread notifications onto the professor's desk, and a group that never escalates has no
          // business putting anything there.
          ...(reminderPolicy.escalate ? { important: true } : {}),
        },
        actor,
        // No portal dedupe, unlike the outreach sweeps: each reminder here is a deliberate repeat of
        // the same text an interval apart, and deduping it would file nothing, read as "not
        // reached" below, and stall the count. A failed channel send is not retried in a loop
        // either way -- the portal card was filed, so the pass is stamped.
        audience === "alumni" ? { allowAlumni: true, alumniCalendarFallback: true } : {},
      );
      if (!sent.ok) {
        skipped.push({ member_id: member.id, reason: sent.error.message });
        continue;
      }
      skipped.push(...sent.payload.skipped);
      // Counted only when the member was actually told something -- the channel send went out (or
      // may have: see nudgeReachedMember) or a portal notification was filed. A member the funnel
      // refused outright (not on the nudge list, the head professor) got nothing, and stamping them
      // anyway would walk them up the count to an escalation about reminders they never received.
      const reached =
        nudgeReachedMember(sent.payload, member.id) ||
        (sent.payload.portal_notified ?? []).includes(member.id);
      if (!reached) {
        continue;
      }
      dormant.push(member.id);
      stamps.push(
        { domain: "engagement_reminder", subjectId: member.id, memberId: member.id },
        longTermReminderStamp(member.id),
      );
    }

    this.stampNudgeLedger(stamps, nowIso);
    const unclassified = this.unclassifiedReminderMembers();
    this.recordAudit({
      type: "members.disengagement_swept",
      actor,
      details: {
        reminded: reminded.length,
        escalated: escalated.length,
        dormant: dormant.length,
        dormant_escalated: dormantEscalated.length,
        skipped: skipped.length,
        flagged: flagged.length,
        ladder_member_types: [...adminBotDormantChaseMemberTypes],
        policy_groups: adminBotEngagementAudiences.filter((group) => policy[group].enabled),
        unclassified,
        enforced: enforce,
        // The preview, named, so the decision to switch the policy on can be checked afterwards
        // against what it said it would do.
        ...(enforce
          ? {}
          : {
              would_remind: wouldRemind.map((entry) => entry.member_id),
              would_escalate: wouldEscalate.map((entry) => entry.member_id),
            }),
      },
    });
    return {
      ok: true,
      status: 200,
      payload: {
        reminded,
        escalated,
        dormant,
        dormant_escalated: dormantEscalated,
        skipped,
        flagged,
        unclassified,
        enforced: enforce,
        ...(enforce
          ? {}
          : { preview: { would_remind: wouldRemind, would_escalate: wouldEscalate } }),
      },
    };
  }

  /**
   * Put this member's onboarding reminders on the professor's desk.
   *
   * Stamps `escalated_at` on the notifications the ladder already filed, which is the same channel
   * `escalateStaleNudges` uses and the one `listEscalatedNudges` reads -- so these arrive on the
   * page the professor already works through, grouped by member, with the reminder's own title as
   * the line item. A second queue would have been a second place to forget to look.
   *
   * Only unread, un-escalated ones: a member who has already answered is not raised, and nothing
   * is raised twice.
   */
  private escalateOnboardingFollowUp(memberId: string, nowIso: string): number {
    const due = this.store
      .listMemberNotifications(memberId)
      .filter(
        (notification) =>
          notification.important && !notification.read_at && !notification.escalated_at,
      );
    for (const notification of due) {
      this.store.saveMemberNotification({ ...notification, escalated_at: nowIso });
    }
    return due.length;
  }

  /**
   * Chases the members whose checklist is still open, on its own clock.
   *
   * The cycle is what makes this measurable. A checklist opens at registration or when somebody's
   * standing changes, and this asks about it ten days later and every two months after that --
   * from when *that* cycle opened, so a member promoted in their third year is chased about the
   * promotion rather than about an account created in their first.
   *
   * Deliberately not marked important, so it does not reach the head professor. Onboarding reading
   * is worth asking about repeatedly and is not worth a three-way DM: the escalating nudges are the
   * three the lab chose, and quietly adding a fourth would be the fastest way to make all of them
   * ignorable.
   *
   * Server-computed, like the other sweeps: nothing about who is chased or what is said comes from
   * the caller.
   */
  async chaseOpenOnboarding(
    actor: string,
    options: { nowIso?: string } = {},
  ): Promise<
    AdminBotServiceResponse<{
      nudged: Array<{ member_id: string; open_steps: number; days_open: number }>;
      skipped: AdminBotMemberNudgeSkip[];
    }>
  > {
    const now = options.nowIso ? new Date(options.nowIso) : new Date();
    const nowIso = now.toISOString();
    const nudged: Array<{ member_id: string; open_steps: number; days_open: number }> = [];
    const skipped: AdminBotMemberNudgeSkip[] = [];
    const policy = this.engagementPolicy();
    const ledger = this.nudgeLedgerIndex();
    const enforce = this.engagementEnforced();

    for (const member of this.store.listLabMembers()) {
      // The checklist is for people currently working in the lab. Chasing somebody who has left is
      // worse than not chasing at all.
      if (member.status === "alumni" || member.status === "external") {
        continue;
      }
      const onboarding = member.onboarding;
      const open = (onboarding?.steps ?? []).filter(
        (step) => step.required && step.status !== "complete",
      );
      if (!open.length) {
        continue;
      }
      // A cycle with no stamp predates this feature. Treated as opened now rather than at the epoch,
      // so the change does not chase the whole lab on the day it ships.
      const openedAt = onboarding?.opened_at ?? member.created_at ?? nowIso;
      const daysOpen = daysBetween(openedAt, now);
      if (daysOpen < adminBotOnboardingFirstChaseDays) {
        continue;
      }
      const lastNudged = onboarding?.last_nudged_at;
      if (lastNudged && daysBetween(lastNudged, now) < adminBotOnboardingRepeatChaseDays) {
        continue;
      }
      // Only with the policy on (engagementEnforced); off, the checklist keeps its own clock alone.
      const gate = enforce
        ? this.longTermReminderGate(member, "onboarding_chase", { policy, ledger, now })
        : ({ allowed: true } as const);
      if (!gate.allowed) {
        // Not stamped: the checklist's own clock stays where it was, so the next pass the cycle
        // allows picks this member up rather than waiting another two months.
        if (gate.reason !== "off") {
          skipped.push({ member_id: member.id, reason: longTermReminderSkipReason(gate) });
        }
        continue;
      }
      const sent = await this.sendMemberNudge(
        {
          channel: "slack",
          recipient_member_ids: [member.id],
          message: buildOnboardingChaseMessage({
            openLabels: open.map((step) => step.label),
            days: daysOpen,
            reason: onboarding?.reason ?? "registration",
          }),
          kind: "nudge",
          title: "Your setup checklist is still open",
          tab: "myOnboarding",
        },
        actor,
      );
      if (!sent.ok) {
        skipped.push({ member_id: member.id, reason: sent.error.message });
        continue;
      }
      skipped.push(...sent.payload.skipped);
      // Stamped whether or not Slack took it: the notification was filed either way, and a member
      // whose Slack is unlinked must not be re-chased every night because the DM never landed.
      this.store.saveLabMember({
        ...member,
        onboarding: { ...(onboarding as AdminBotMemberOnboarding), last_nudged_at: nowIso },
        updated_at: nowIso,
      });
      nudged.push({ member_id: member.id, open_steps: open.length, days_open: daysOpen });
    }
    this.stampNudgeLedger(
      nudged.map((row) => longTermReminderStamp(row.member_id)),
      nowIso,
    );

    this.recordAudit({
      type: "onboarding.chased",
      actor,
      details: {
        first_chase_days: adminBotOnboardingFirstChaseDays,
        repeat_days: adminBotOnboardingRepeatChaseDays,
        nudged: nudged.length,
        skipped: skipped.length,
      },
    });
    return { ok: true, status: 200, payload: { nudged, skipped } };
  }

  /**
   * Asks the head professor to chase what AdminBot could not.
   *
   * The escalation is a three-way Slack DM -- AdminBot, the head professor and the member -- rather
   * than a message about the member sent to the professor. The member is in the room because the
   * point is to get the thing done, not to report them: a private complaint is how somebody finds
   * out weeks later that they were being discussed, and the group DM is the version of this that
   * nobody has to be told about afterwards.
   *
   * Only important, unread nudges older than the window escalate, and each escalates once. The
   * stamp goes on whether or not Slack accepted the message: a second escalation is far worse than
   * a missed one -- the first is the lab appearing to nag through its professor.
   *
   * Server-computed, like the mandatory-fields sweep: the caller chooses nothing about who is
   * chased or what is said, so cron can run it under the service principal.
   */
  async escalateStaleNudges(
    actor: string,
    options: { nowIso?: string } = {},
  ): Promise<
    AdminBotServiceResponse<{
      escalated: Array<{ member_id: string; notification_id: string; title: string }>;
      skipped: AdminBotMemberNudgeSkip[];
    }>
  > {
    const settings = this.resolveSettings();
    const headProfessorId = settings.head_professor_member_id?.trim();
    if (!headProfessorId) {
      return serviceError(409, "no head professor is configured to escalate to");
    }
    const headProfessor = this.store.getLabMember(headProfessorId);
    // A roster row, but no longer a Slack account. This used to refuse the whole pass unless the
    // professor had a linked Slack, because the escalation opened a DM with them in it. It no
    // longer does -- their copy is the queue on their own page -- so requiring a Slack account
    // would now stop every member's escalation over a channel nothing sends to.
    if (!headProfessor) {
      return serviceError(409, "the configured head professor is not on the roster");
    }
    const now = options.nowIso ? new Date(options.nowIso) : new Date();
    const nowIso = now.toISOString();
    const cutoff = now.getTime() - adminBotNudgeEscalateAfterDays * 24 * 60 * 60 * 1000;
    const escalated: Array<{ member_id: string; notification_id: string; title: string }> = [];
    const skipped: AdminBotMemberNudgeSkip[] = [];
    const controlUiUrl = resolveAdminBotControlUiUrl();

    for (const member of this.store.listLabMembers()) {
      // The head professor does not chase themselves, and alumni are no longer the lab's to chase.
      if (member.id === headProfessorId || member.status === "alumni") {
        continue;
      }
      const due = this.store
        .listMemberNotifications(member.id)
        .filter(
          (notification) =>
            notification.important &&
            !notification.read_at &&
            !notification.escalated_at &&
            Date.parse(notification.created_at) <= cutoff,
        )
        .toSorted((left, right) => left.created_at.localeCompare(right.created_at));
      if (!due.length) {
        continue;
      }
      // One DM per member, however many things are overdue. Three separate group DMs about three
      // reminders is the professor being nagged, which is the thing this must not become.
      const stampFirst = () => {
        for (const notification of due) {
          this.store.saveMemberNotification({ ...notification, escalated_at: nowIso });
        }
      };
      if (!member.slack_user_id) {
        stampFirst();
        skipped.push({ member_id: member.id, reason: "member has no slack_user_id" });
        continue;
      }
      const message = buildNudgeEscalationMessage({
        memberName: member.name,
        ...(member.preferred_name ? { preferredName: member.preferred_name } : {}),
        professorName: headProfessor.name,
        outstanding: due.map((notification) => {
          const url = nudgeTabUrl(controlUiUrl, notification.tab);
          return { title: notification.title, body: notification.body, ...(url ? { url } : {}) };
        }),
        days: adminBotNudgeEscalateAfterDays,
      });
      // The member, and only the member. This used to open a three-way DM with the head professor
      // in it, on the reasoning that a private complaint is how somebody finds out weeks later they
      // were being discussed. That reasoning still holds -- and is still satisfied, because the
      // member is told here in as many words that it has gone to the professor.
      //
      // What changed is the professor's copy. AdminBot sends the PI nothing: their queue is the
      // escalation list on their own page (see listEscalatedNudges), which `stampFirst` above has
      // already written to. A DM as well would be the same item said twice to the one person who
      // cannot act on it by replying.
      const proposed = this.createProposal({
        type: "member_nudge.escalate",
        summary: `Tell ${member.name} their overdue nudges are now with ${headProfessor.name}: ${truncateForSummary(message)}`,
        target: {
          service: "slack",
          channel: "slack",
          target: member.slack_user_id,
          recipientMemberId: member.id,
        },
        proposed_payload: {
          channel: "slack",
          user_ids: [member.slack_user_id],
          message,
        },
        undo_plan: "Send a follow-up in the same DM saying it is handled.",
      });
      // Stamped before the send, and left stamped either way. See the header.
      stampFirst();
      if (!proposed.ok) {
        skipped.push({ member_id: member.id, reason: proposed.error.message });
        continue;
      }
      const executed = await this.execute(proposed.payload.id, { dry_run: false });
      if (!executed.ok) {
        skipped.push({ member_id: member.id, reason: executed.error.message });
        continue;
      }
      for (const notification of due) {
        escalated.push({
          member_id: member.id,
          notification_id: notification.id,
          title: notification.title,
        });
      }
    }

    this.recordAudit({
      type: "member_nudge.escalated",
      actor,
      details: {
        after_days: adminBotNudgeEscalateAfterDays,
        head_professor_member_id: headProfessorId,
        escalated: escalated.length,
        skipped: skipped.length,
      },
    });
    return { ok: true, status: 200, payload: { escalated, skipped } };
  }

  private async assessMemberProfilePhoto(
    member: AdminBotLabMember,
    checkedAt: string,
  ): Promise<AdminBotProfilePhotoAssessment> {
    if (!member.slack_user_id) {
      return {
        compliant: false,
        issues: ["missing_slack_user_id"],
        summary: "No Slack account is linked yet, so the profile photo cannot be reviewed.",
        checked_at: checkedAt,
        source: "heuristic",
      };
    }
    const reviewer = this.options.reviewSlackProfilePhoto;
    if (!reviewer) {
      return {
        compliant: false,
        issues: ["reviewer_unavailable"],
        summary:
          "Automated photo review is not configured yet. Please use a professional, front-facing headshot with a clean background.",
        checked_at: checkedAt,
        source: "heuristic",
      };
    }
    try {
      const result = await reviewer({ slackUserId: member.slack_user_id });
      return {
        compliant: result.compliant,
        issues: result.issues.map((issue) => issue.trim()).filter(Boolean),
        summary: result.summary.trim(),
        checked_at: checkedAt,
        ...(result.photoUrl ? { photo_url: result.photoUrl } : {}),
        source: result.source ?? "ai",
      };
    } catch (error) {
      return {
        compliant: false,
        issues: ["review_failed"],
        summary: `Automated photo review failed: ${error instanceof Error ? error.message : String(error)}`,
        checked_at: checkedAt,
        source: "heuristic",
      };
    }
  }

  async processSlackChannelNamingEvent(
    event: AdminBotSlackChannelNamingEvent,
    actor = "slack-monitor",
  ): Promise<
    AdminBotServiceResponse<{
      status: "compliant" | "pending" | "reminder_sent";
      channel_id: string;
      channel_name: string;
      suggested_name?: string;
    }>
  > {
    const channelId = event.channel_id.trim();
    const channelName = normalizeSlackChannelName(event.channel_name);
    if (!channelId) {
      return serviceError(400, "channel_id is required");
    }
    if (!channelName) {
      return serviceError(400, "channel_name is required");
    }
    const naming = evaluateSlackChannelName({
      channelName,
      purpose: normalizeOptionalString(event.purpose),
      topic: normalizeOptionalString(event.topic),
    });
    if (naming.valid) {
      this.store.deleteSlackChannelNamingRecord(channelId);
      return {
        ok: true,
        status: 200,
        payload: {
          status: "compliant",
          channel_id: channelId,
          channel_name: channelName,
        },
      };
    }
    const now = new Date().toISOString();
    const existing = this.store.getSlackChannelNamingRecord(channelId);
    const ownerUserId = normalizeOptionalString(event.owner_user_id) ?? existing?.owner_user_id;
    let reminderSentAt = existing?.reminder_sent_at;
    let reminderActionId = existing?.reminder_action_id;
    if (!reminderSentAt && ownerUserId) {
      const reminder = await this.sendSlackChannelNamingNotice({
        ownerUserId,
        channelId,
        channelName,
        suggestedName: naming.suggestedName,
      });
      if (reminder.ok) {
        reminderSentAt = now;
        reminderActionId = reminder.payload.id;
      }
    }
    this.store.saveSlackChannelNamingRecord({
      channel_id: channelId,
      latest_channel_name: channelName,
      ...(ownerUserId ? { owner_user_id: ownerUserId } : {}),
      expected_prefix: naming.expectedPrefix,
      suggested_name: naming.suggestedName,
      first_seen_at: existing?.first_seen_at ?? now,
      last_seen_at: now,
      ...(reminderSentAt ? { reminder_sent_at: reminderSentAt } : {}),
      ...(reminderActionId ? { reminder_action_id: reminderActionId } : {}),
    });
    this.recordAudit({
      type: "slack.channel_naming_checked",
      actor,
      details: {
        channel_id: channelId,
        channel_name: channelName,
        suggested_name: naming.suggestedName,
        reminded: Boolean(reminderSentAt),
      },
    });
    return {
      ok: true,
      status: 200,
      payload: {
        status: reminderSentAt ? "reminder_sent" : "pending",
        channel_id: channelId,
        channel_name: channelName,
        suggested_name: naming.suggestedName,
      },
    };
  }

  /**
   * One pass over the channels whose reminder window has run out, filing a rename for each.
   *
   * Proposes; it does not rename. This used to call `execute` on the proposal it had just written,
   * which made it the only sweep in the system that approved its own work -- and renaming somebody
   * else's channel is not a clerical correction, it is a visible statement about their channel that
   * lands with no warning beyond a DM sent two days earlier. It is now an ordinary T3 action: the
   * proposal appears on the Actions tab with the current name, the suggested one, and the owner,
   * and an admin decides.
   *
   * The consequence for the record is that it survives the sweep instead of being deleted on
   * rename. A channel drops out of the ledger when it actually becomes compliant -- the top of the
   * loop, driven by the rename event -- which is true whether the new name came from the owner or
   * from an approved proposal, so no post-approval bookkeeping is needed here. `rename_action_id`
   * is what keeps a re-run from filing a second rename for a channel already waiting.
   */
  async runSlackChannelNamingSweep(
    actor = "slack-monitor",
    nowIso = new Date().toISOString(),
  ): Promise<
    AdminBotServiceResponse<{
      scanned: number;
      reminders_pending: number;
      renames_proposed: number;
      renames_awaiting_approval: number;
      skipped: number;
    }>
  > {
    const records = this.store.listSlackChannelNamingRecords();
    const dueBefore = new Date(
      Date.parse(nowIso) - SLACK_CHANNEL_NAMING_RENAME_AFTER_MS,
    ).toISOString();
    let remindersPending = 0;
    let renamesProposed = 0;
    let awaitingApproval = 0;
    let skipped = 0;
    for (const record of records) {
      const naming = evaluateSlackChannelName({ channelName: record.latest_channel_name });
      if (naming.valid) {
        this.store.deleteSlackChannelNamingRecord(record.channel_id);
        continue;
      }
      if (!record.reminder_sent_at || record.reminder_sent_at > dueBefore) {
        remindersPending += 1;
        continue;
      }
      // Already asked. A proposal an admin has not answered yet is the normal state for a sweep
      // that can be pressed twice in a morning, so it is reported rather than re-filed. A rejected
      // one is not re-filed either: "no" is an answer, and a job that asked again every run would
      // be arguing with the person it is meant to be asking.
      if (record.rename_action_id) {
        const existing = this.store.getProposal(record.rename_action_id);
        if (existing && existing.status !== "executed") {
          awaitingApproval += 1;
          continue;
        }
      }
      const rename = this.createProposal({
        type: "slack.rename_channel",
        summary: `Rename Slack channel #${record.latest_channel_name} to #${record.suggested_name}`,
        target: {
          service: "slack",
          channel_id: record.channel_id,
        },
        proposed_payload: {
          channel_id: record.channel_id,
          new_name: record.suggested_name,
        },
        rationale: record.owner_user_id
          ? `Channel naming policy: still non-compliant more than 48 hours after <@${record.owner_user_id}> was reminded.`
          : "Channel naming policy: still non-compliant more than 48 hours after the reminder.",
        undo_plan:
          "Rename the channel again if a lab admin decides another compliant name is better.",
      });
      if (!rename.ok) {
        skipped += 1;
        continue;
      }
      this.store.saveSlackChannelNamingRecord({
        ...record,
        rename_action_id: rename.payload.id,
      });
      renamesProposed += 1;
    }
    this.recordAudit({
      type: "slack.channel_naming_swept",
      actor,
      details: {
        scanned: records.length,
        renames_proposed: renamesProposed,
        renames_awaiting_approval: awaitingApproval,
        reminders_pending: remindersPending,
      },
    });
    return {
      ok: true,
      status: 200,
      payload: {
        scanned: records.length,
        reminders_pending: remindersPending,
        renames_proposed: renamesProposed,
        renames_awaiting_approval: awaitingApproval,
        skipped,
      },
    };
  }

  /**
   * The one DM this policy sends: the heads-up, when a non-compliant channel is first seen.
   *
   * There used to be a second, sent right after the sweep renamed a channel to tell its owner it
   * had happened. The sweep no longer renames anything -- it files a proposal an admin approves --
   * so that message had no honest moment to be sent: at proposal time it would claim a rename that
   * has not happened, and there is no hook after approval to send it from. Rather than keep an
   * unreachable branch whose text asserts something false, it is gone. The owner's warning is this
   * one, sent two days earlier, which is what the window is for.
   */
  private async sendSlackChannelNamingNotice(params: {
    ownerUserId: string;
    channelId: string;
    channelName: string;
    suggestedName: string;
  }): Promise<AdminBotServiceResponse<AdminBotStoredProposal>> {
    const message = [
      `Hi <@${params.ownerUserId}>,`,
      `the channel #${params.channelName} does not follow the lab naming policy.`,
      `Please rename it to something like #${params.suggestedName} within 48 hours.`,
      "Allowed prefixes: proj-, meeting-, group-, lab-, students-, etc-.",
    ].join(" ");
    const proposal = this.createProposal({
      type: "slack.channel_naming_notify_owner",
      summary: `Remind Slack channel owner about naming policy for #${params.channelName}`,
      target: {
        service: "slack",
        owner_user_id: params.ownerUserId,
        channel_id: params.channelId,
      },
      proposed_payload: {
        owner_user_id: params.ownerUserId,
        message,
      },
      rationale: "Owner notification before policy enforcement.",
      undo_plan: "Send a follow-up clarification if the channel context needs correction.",
    });
    if (!proposal.ok) {
      return proposal;
    }
    const executed = await this.execute(proposal.payload.id, { dry_run: false });
    if (!executed.ok) {
      return executed;
    }
    return {
      ok: true,
      status: 200,
      payload: this.store.getProposal(proposal.payload.id) ?? proposal.payload,
    };
  }

  pruneAuditEventsBefore(cutoffIso: string): number {
    return this.store.pruneAuditEventsBefore(cutoffIso);
  }

  private recordAudit(event: Omit<AdminBotAuditEvent, "id" | "timestamp">): void {
    this.store.recordAudit({
      id: `aud_${randomUUID()}`,
      timestamp: new Date().toISOString(),
      ...event,
    });
    this.pruneRetainedAuditEvents();
  }

  private pruneRetainedAuditEvents(): void {
    const retentionDays = this.options.auditRetentionDays;
    if (typeof retentionDays !== "number" || retentionDays < 0) {
      return;
    }
    this.store.pruneAuditEventsBefore(retentionCutoffIso(retentionDays));
  }

  private resolveSettings(): AdminBotSettings {
    return (
      this.store.getSettings() ?? {
        ...DEFAULT_SETTINGS,
        updated_at: new Date(0).toISOString(),
      }
    );
  }
}

export function payloadHash(value: unknown): string {
  return createHash("sha256").update(stableJson(value)).digest("hex");
}

/**
 * The resolution an `email_review.resolve` proposal is asking to have applied.
 *
 * Read defensively rather than cast: this payload is what an approval press turns into a write, so
 * a shape that does not parse has to fail the execution loudly instead of resolving the wrong item
 * or resolving it the wrong way.
 */
function emailReviewResolutionPayload(
  proposal: AdminBotStoredProposal,
): { message_id: string; resolution: AdminBotEmailReviewResolution } | undefined {
  if (proposal.type !== "email_review.resolve") {
    return undefined;
  }
  const payload = proposal.proposed_payload;
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return undefined;
  }
  const row = payload as Record<string, unknown>;
  const messageId = typeof row.message_id === "string" ? row.message_id.trim() : "";
  const resolution = parseEmailReviewResolution(row.resolution);
  return messageId && resolution ? { message_id: messageId, resolution } : undefined;
}

function deadlinePayload(proposal: AdminBotStoredProposal): DeadlinePublicationPayload | undefined {
  return proposal.type === "deadline.publish" &&
    isDeadlinePublicationPayload(proposal.proposed_payload)
    ? proposal.proposed_payload
    : undefined;
}

function firstDeadlineValidationError(
  errors: Partial<Record<keyof DeadlineProposalInput, string>>,
): string {
  return Object.values(errors)[0] ?? "deadline proposal is invalid";
}

const SELF_PROFILE_EDITABLE_FIELDS = [
  "name",
  "preferred_name",
  "slack_user_id",
  // Slack-derived, not something a member types: the roster sync writes it through the service
  // principal, which lands on this same whitelist. Governance fields stay in the privileged list.
  "slack_channels",
  // Written by the Slack activity sweep through the service principal, never typed by a member.
  "slack_messages_7d",
  "slack_activity_checked_at",
  "role",
  "research_branch",
  "research_topics",
  // The member's own account of their work. Self-editable by definition: a pitch an admin wrote
  // for somebody is not the thing the field is for.
  "elevator_pitch",
  "projects",
  "hours_per_week",
  "availability",
  "location",
  "current_city",
  // "Show me on the lab map as": the member's own privacy choice, so theirs alone to make.
  "map_visibility",
  "affiliation",
  "timezone",
  "personal_website",
  "openreview_id",
  "avatar_url",
  "cv_url",
  "intake_form_url",
  "intake_form_unavailable",
  "arr_reviewer_qualified",
  "arr_review_capacity",
  // The member's own one-on-one folder. Self-editable because in practice either side creates it
  // -- whoever made the folder pastes the link -- and an admin-only field would leave the member
  // looking at a blank row they cannot fill from the link already in their Drive. Mandatory too
  // (adminBotMandatoryProfileFields), which only works because it is on this list: a required field
  // the member cannot write is a nudge nobody can act on.
  "one_on_one_folder_url",
  "linkedin_url",
  // LinkedIn publishes no vanity-URL-to-URN mapping, so this is a value somebody has to look up --
  // but the member can look it up as easily as an admin, and the field's own help text has always
  // told them to, pointing at the collector tool that reads it off their own account. The control
  // was disabled and self updates carrying a URN were dropped here, so that instruction could not
  // be followed. Both halves are fixed: the member may now paste one in.
  //
  // And is asked for one. It is off adminBotAdminOwnedProfileFields now, so it carries a mandatory
  // mark, counts in the completion ledger and is named by the reminder like every other required
  // field -- a deliberate step up in what the lab chases, since almost nobody on the roster has
  // supplied a URN yet.
  "linkedin_urn",
  "twitter_url",
  "twitter_followers",
  "linkedin_followers",
  "github_url",
  "scholar_url",
  "acl_anthology_url",
  "calendar_email",
  "joined_month",
  "graduated_month",
  "birthday",
  "whatsapp",
  "correspondence_email",
  "slack_email",
  "safe_eu_email",
  "safe_eu_forwarding_address",
  "gmail_forwarding_address",
  // What the member wants from the next merch order. Theirs to state and theirs to change, right
  // up until somebody places it.
  "merch_requests",
  // Which languages the member can annotate in. Theirs to state; checked against the closed list.
  "annotation_languages",
  "next_position",
  // Confidential on read (see adminBotConfidentialMemberFields); self-editable like any other
  // field a member writes about themselves.
  "personal_circumstances",
  // The member's own expenses waiting to be claimed. Confidential on read, like personal_circumstances.
  "financial_support_needs",
  "lesswrong_url",
  "other_socials",
  "notes",
  "availability",
  "time_off",
  "milestones",
  "trips",
  "dismissed_deadlines",
  // The prose that goes with the three lists above. Admin-visible on read (see
  // adminBotScheduleMemberFields) and self-editable, like the rows it explains.
  "availability_notes",
  "availability_doc_url",
  // The link only. cv_snapshot is deliberately absent: it is what the scan compares against, so a
  // member who could write it could hide or invent their own career changes.
  "cv_url",
] as const;

const SELF_PROFILE_PRIVILEGED_FIELDS = [
  "cli_role",
  "privilege_level",
  // Decide who the batch sweeps address, so they are not facts a member states about themselves.
  "test_onboard_batch",
  "member_type",
  // The nudge allowlist. Refused loudly rather than dropped quietly: a member who could add
  // themselves would make the list something other than what the lab put on it.
  "receives_nudges",
  // An admin's "never message this person" for meetup intros; members turn intros off instead.
  "do_not_contact",
  "collaborator_subgroup",
  "access_overrides",
  "status",
  "email",
] as const;

// What an author may maintain on their own paper: the record's own description, venue outcome,
// plus every artifact link (conference and topic live there too).
const OWN_PAPER_EDITABLE_FIELDS = [
  "title",
  // The project's short name and when it started. Both are the author's own answers about their
  // own project, and both are asked for at creation, so they have to be writable by the member
  // filing it -- a field the create form collects and the service drops is the worst of both.
  "alias",
  "started_on",
  "authors",
  "current_step",
  "artifacts",
  "notes",
  // Who read the draft. The author's own record of who they asked, so it is theirs to edit.
  "feedback_givers",
  // What each author does on the paper. Theirs to write for the same reason the author list is.
  "author_roles",
  // Who the author list actually names. Editable by an author for the same reason `authors` is --
  // and it is the field that decides which coauthors can see the paper at all, so a member adding
  // a colleague here is giving them access to a paper they already wrote.
  "author_links",
  // Where the paper is aimed and when it is due. An author's own call, and it moves -- a missed
  // deadline, a change of plan -- so it belongs with the fields they edit on their own card.
  "venue",
  "deadline",
  // The venue's answer and the publication details are facts the authors report. These controls
  // are shown on their project card, so accepting them here is what makes that visible form an
  // actual write rather than either a 400 (`venue_decision`) or a silent no-op (the other four).
  "venue_decision",
  "accepted_venue",
  "accepted_year",
  "is_archival",
  "presentation_type",
] as const;

// Governance the paper flow drives: mentor assignment, the reviewer checklist, and reminder cadence
// (escalation windows and the head professor who gets escalated to). Ownership is server-stamped.
//
// The nudge-targeting and workflow fields are here for the same reason: `first_author_member_id`
// decides who every nudge on this paper goes to, `attempt` controls the submission history, and
// `dormant_override` exempts a paper from the dormancy rule. Named explicitly rather than left to
// fall off the editable list, so a member who tries gets a refusal instead of a silent no-op.
const OWN_PAPER_PRIVILEGED_FIELDS = [
  "mentor_member_id",
  "checks",
  "reminder",
  "submitted_by_member_id",
  "first_author_member_id",
  "attempt",
  "dormant_override",
] as const;

function paperMatchesNeedles(paper: AdminBotPaperRecord, needles: string[]): boolean {
  const haystack = [paper.title, paper.artifacts?.topic, ...paper.authors]
    .flatMap((value) => (typeof value === "string" ? [value] : []))
    .join("\n");
  return textMatchesNeedles(haystack, needles);
}

function truncateForSummary(message: string, maxLength = 80): string {
  return message.length > maxLength ? `${message.slice(0, maxLength - 1)}…` : message;
}

function resolvePolicy(proposal: AdminBotActionProposal): AdminBotActionPolicy {
  const defaults = DEFAULT_ACTION_POLICIES[proposal.type];
  const riskTier = proposal.risk_tier ?? defaults.risk_tier;
  const fallback = defaultPolicyForRiskTier(riskTier);
  return {
    ...fallback,
    ...defaults,
    risk_tier: riskTier,
    requires_approval:
      defaults.requires_approval || fallback.requires_approval || defaults.auto_allowed !== true,
  };
}

function defaultPolicyForRiskTier(riskTier: AdminBotRiskTier): AdminBotActionPolicy {
  if (riskTier === "T0" || riskTier === "T1") {
    return autoPolicy(riskTier);
  }
  if (riskTier === "T2" || riskTier === "T3") {
    return approvalPolicy(riskTier, ["admin"]);
  }
  return approvalPolicy(riskTier, ["admin"], 2);
}

function autoPolicy(riskTier: AdminBotRiskTier): AdminBotActionPolicy {
  return {
    risk_tier: riskTier,
    requires_approval: false,
    approver_roles: [],
    min_approvals: 0,
    auto_allowed: true,
  };
}

function approvalPolicy(
  riskTier: AdminBotRiskTier,
  approverRoles: AdminBotApproverRole[],
  minApprovals = 1,
): AdminBotActionPolicy {
  return {
    risk_tier: riskTier,
    requires_approval: true,
    approver_roles: approverRoles,
    min_approvals: minApprovals,
  };
}

/**
 * How many days back a usage window may ask for.
 *
 * Clamped rather than validated because the caller is a query string: `?days=abc` and `?days=1e9`
 * are the same mistake, and a usage page is not worth a 400. The ceiling is a year -- long enough
 * for any question about a term, short enough that the sweep stays one indexed range scan.
 */
function clampReportDays(days: number | undefined, fallback = 30): number {
  if (typeof days !== "number" || !Number.isFinite(days)) {
    return fallback;
  }
  return Math.min(365, Math.max(1, Math.floor(days)));
}

function labMemberRemovalPayload(
  proposal: AdminBotStoredProposal,
): { member_id: string; slack_user_id: string } | undefined {
  const payload = proposal.proposed_payload as Record<string, unknown> | undefined;
  const memberId = typeof payload?.member_id === "string" ? payload.member_id.trim() : "";
  const slackUserId =
    typeof payload?.slack_user_id === "string" ? payload.slack_user_id.trim() : "";
  return memberId ? { member_id: memberId, slack_user_id: slackUserId } : undefined;
}

function serviceError<T>(status: number, message: string): AdminBotServiceResponse<T> {
  return { ok: false, status, error: { message } };
}

// How long a member is left alone after a mandatory-fields reminder. The cron script may run as
// often as it likes -- daily is fine, and gives a member who fills their profile in on day one a
// prompt exit from the list -- but nobody is nudged about the same gap more than once per window.
const MANDATORY_FIELDS_REMINDER_INTERVAL_MS = 3 * 24 * 60 * 60 * 1000;

function longTermReminderKey(memberId: string): string {
  return `long_term_reminder|${memberId}|${memberId}`;
}

function longTermReminderStamp(memberId: string): {
  domain: AdminBotNudgeDomain;
  subjectId: string;
  memberId: string;
} {
  return { domain: "long_term_reminder", subjectId: memberId, memberId };
}

/** Why the shared gate held a member back, in the words a sweep's `skipped` list uses. */
function longTermReminderSkipReason(
  gate: Extract<AdminBotLongTermReminderGate, { allowed: false }>,
): string {
  switch (gate.reason) {
    case "unclassified":
      return "member has no type, and this reminder needs one";
    case "off":
      return `reminder is off for ${gate.audience ?? "this group"}`;
    case "cycle":
      return "already sent a long-term reminder this cycle";
  }
}
const WEEKLY_UPDATE_NUDGE_TITLE = "This week's paper update";
// Eight days: the Sunday sweep asks about the week just ending, so its nudge stays up through the
// following week and gives way to the next Sunday's.
const WEEKLY_UPDATE_NUDGE_SHELF_LIFE_MS = 8 * 24 * 60 * 60 * 1000;

// Re-sent once a week while a slot is still open (PAPER_SLOT_NUDGE_INTERVAL_MS), so a week-old copy
// is either superseded by a newer one or about evidence that has since been filed. By title
// rather than kind: the head professor's PI-review notice is a `paper_slot` too, and it is sent once.
const EVIDENCE_NUDGE_TITLE = "Evidence still missing on your paper";
const EVIDENCE_NUDGE_SHELF_LIFE_MS = 8 * 24 * 60 * 60 * 1000;

// How long a notification of each kind is worth showing when nothing settles it sooner. A workshop
// suggestion is about deadlines a few weeks out and is re-sent by any pass that still finds a match;
// a month-old one-off nudge is past acting on. A kind missing from here (meeting attendance,
// profile, the PI-review notice) stays until something settles it.
const NOTIFICATION_SHELF_LIFE_MS: Partial<Record<string, number>> = {
  workshop: 14 * 24 * 60 * 60 * 1000,
  nudge: 30 * 24 * 60 * 60 * 1000,
};

const RESOLVED_PROFILE_NOTIFICATION_TITLES = new Set([
  "Your profile is missing a required field",
  "Your profile is missing required fields",
  "Your profile needs some info",
]);

// The same idea one level down: a *slot* is left alone for a week after it was nudged about, and so
// is the person (see `sweepPaperNudges`). Per-slot as well as per-person, so filling in two of four
// artifacts genuinely quiets those two and the next pass chases only what is still open. It was
// three days, and people found a DM about the same paper twice a week nagging.
const PAPER_SLOT_NUDGE_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;
// Everything `sweepPaperNudges` sends, which all goes out in the one evidence message.
const PAPER_NUDGE_DOMAINS: ReadonlySet<AdminBotNudgeDomain> = new Set([
  "paper_slot",
  "social_consent",
  "conference_attendance",
  "paper_reimbursement",
  // Only the availability line, which rides along with a paper batch; see sweepPaperNudges.
  "profile_field",
]);

/** One paper's lines in a nudge, or a non-paper group (`heading` set) such as availability. */
type NudgeGroup = {
  venue?: string;
  deadline?: string;
  items: NudgeItem[];
  heading?: string;
  /** The paper the group is about, for its link on the Control UI. Absent on a heading group. */
  paperId?: string;
  /** When this person was last asked anything about this paper, so papers take turns. */
  lastAskedAt?: string;
  /** What the paper already has, so the message says what was seen as well as what is missing. */
  done?: NudgeDoneItem[];
  moreItems?: number;
  morePapers?: number;
};

/** Map key for the availability group. A paper title never starts with NUL, so it cannot collide. */
const AVAILABILITY_NUDGE_GROUP = "\u0000availability";

// A venue-cycle stage is asked about once a week, the same as a slot. The author
// cannot make the answer arrive any sooner -- the venue decides when reviews land -- so a tighter
// cadence buys nothing and spends the one thing that makes these mails work, which is that
// receiving one still means something.
const PAPERFLOW_STAGE_NUDGE_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;
/**
 * Weekly follow-ups on one paper's stage stop after this many unanswered mails (about a month).
 * The ledger only counts mails that actually went out, so a failed send never uses one up.
 */
const PAPERFLOW_STAGE_NUDGE_CAP = 4;

/**
 * Whether a sendMemberNudge result means the member may have the message, which is what every
 * sweep stamps its ledger on. `executed` plainly counts. `unknown` (the connector raised mid-send)
 * counts too: it may already be in their inbox, and resending it on the next pass is how one
 * reminder becomes two -- it waits for the normal follow-up cadence instead. `not_delivered` (a
 * kill switch) and `failed` do not count, so the next pass tries again and a failed send never
 * uses up a follow-up.
 */
function nudgeReachedMember(result: AdminBotMemberNudgeResult, memberId: string): boolean {
  if (!result.deliveries) {
    return result.created.length > 0;
  }
  return result.deliveries.some(
    (delivery) =>
      delivery.member_id === memberId &&
      (delivery.outcome === "executed" || delivery.outcome === "unknown"),
  );
}

// Fixed order, so a person owed slots in two roles on the same paper reads them in the same order
// every time.
function isAdminBotAttendanceState(
  value: string,
): value is (typeof adminBotAttendanceStates)[number] {
  return (adminBotAttendanceStates as readonly string[]).includes(value);
}

function isAdminBotReimbursementState(
  value: string,
): value is (typeof adminBotReimbursementStates)[number] {
  return (adminBotReimbursementStates as readonly string[]).includes(value);
}

// The one list, shared with the Control UI through the contracts module so the reminder can never
// chase a field the profile page calls optional -- or one it calls required but will not let the
// member type. See adminBotMemberAnswerableProfileFields for what each exclusion is for.
//
// Both sides used to drop exactly one field and drop a *different* one, so the two counts agreed at
// twelve while the two sets did not, and nothing in either page's arithmetic could show it.
/** The access-matrix row that puts a collaborator in a project's own channel. */
const PROJECT_CHANNEL_ACCESS_ITEM = "project_channel";

const MANDATORY_PROFILE_FIELDS = adminBotMemberAnswerableProfileFields;
/**
 * Whether the lab holds any address at all for this member.
 *
 * All three columns, because they are three different addresses rather than a preference order:
 * `email` is the login identity, `calendar_email` is the Google account invites go to, and
 * `correspondence_email` is where outreach is written. A bulk-imported row routinely carries only
 * the last of these, and treating it as unreachable would delete somebody the lab mails weekly.
 */
function memberHasAnyEmail(member: AdminBotLabMember): boolean {
  return [member.email, member.calendar_email, member.correspondence_email].some(
    (value) => typeof value === "string" && value.trim() !== "",
  );
}

/**
 * How many entries a member has put on their Time Availability page.
 *
 * "Timeline" in the brainstorming doc is that page: the hours-per-week rows, the time off, the
 * dated milestones and the trips. Counted together rather than reported per list because the
 * question it answers is "has this person told us when they are working at all", and one row of
 * any kind is a different situation from none.
 */
function countTimelineEntries(member: AdminBotLabMember): AdminBotMemberTimelineCounts {
  const availability = member.availability?.length ?? 0;
  const timeOff = member.time_off?.length ?? 0;
  const milestones = member.milestones?.length ?? 0;
  const trips = member.trips?.length ?? 0;
  return {
    availability,
    time_off: timeOff,
    milestones,
    trips,
    total: availability + timeOff + milestones + trips,
  };
}

/**
 * Least finished first, which is the order this list is worked in.
 *
 * Missing profile fields dominate the sort and timeline entries break the tie: a member with a
 * blank profile is a bigger gap than one who filled everything in but has not planned their term,
 * and the name is the last tiebreak so the order is stable between reads.
 */
function byProfileProgress(
  left: AdminBotMemberProfileOverviewRow,
  right: AdminBotMemberProfileOverviewRow,
): number {
  if (left.missing_fields.length !== right.missing_fields.length) {
    return right.missing_fields.length - left.missing_fields.length;
  }
  if (left.timeline.total !== right.timeline.total) {
    return left.timeline.total - right.timeline.total;
  }
  return left.name.localeCompare(right.name);
}

/**
 * The ask, urgent, with the reason attached to it.
 *
 * Urgency here is a fact rather than a tone: the meeting is tomorrow morning, the planning happens
 * *in* that meeting, and a paper with no venue on it at 9:30 is a paper that gets planned around
 * rather than planned for. So the deadline leads, the consequence is concrete, and the ask is one
 * line somebody can act on from their phone. What it does not do is manufacture alarm -- no
 * all-caps, no "URGENT" prefix, no threat. A reminder that shouts every week stops being read by
 * the third week, and this one needs to work tomorrow.
 */
function buildPreRegistrationMessage(params: { venue: string; paperCount: number }): string {
  const papers = params.paperCount === 1 ? "your paper" : `your ${params.paperCount} active papers`;
  return [
    `*Needed before tomorrow's 9:30 group meeting* — none of ${papers} is registered for ` +
      `${params.venue} yet.`,
    "",
    `We plan the next six weeks in that meeting: who reviews what, who needs mentor time, and ` +
      `whose deadline lands where. All of it comes off the pre-registration list, so a paper that ` +
      `is not on it tomorrow morning is a paper the lab plans *around* instead of planning *for* ` +
      `— and that is how three people end up needing the same reviewer in the same week.`,
    "",
    `Please do it tonight: My Projects & Papers → *Pre-register a paper* → pick the venue and a ` +
      `rough likelihood for each one. Two minutes. A guess is a real answer — 50% tells us far ` +
      `more than a blank does.`,
  ].join("\n");
}

/**
 * For somebody who has registered something: the rest of their papers still need an answer.
 *
 * Same deadline, gentler opening. They have already done the thing being asked for once, and
 * opening on what they have not done reads as a complaint rather than a reminder.
 */
function buildRegistrationUpdateMessage(params: { venue: string; unregistered: number }): string {
  const papers =
    params.unregistered === 1
      ? "one other active paper"
      : `${params.unregistered} other active papers`;
  return [
    `*Before tomorrow's 9:30 group meeting* — thanks for registering for ${params.venue}. You ` +
      `have ${papers} with no venue on it yet.`,
    "",
    `We plan reviewer load and mentor time off the full list tomorrow morning, so the gaps are ` +
      `what bite: not everything is going to ${params.venue}, and knowing which ones are not is ` +
      `just as useful as knowing which ones are.`,
    "",
    "Please finish it tonight: My Projects & Papers → *Pre-register a paper*, venue and rough " +
      "likelihood for each of the rest. Two minutes.",
  ].join("\n");
}

/**
 * The reminder, in the shape of whatever this person is actually missing.
 *
 * Their own missing subset, not the lab-wide list. Naming every checked field made a member who was
 * short one item read a message about eleven others, which is how a reminder teaches people that it
 * is not about them -- and it hid the linkedin_urn bug for as long as it ran, because a complete
 * profile and a nearly complete one got the identical sentence.
 *
 * Still nobody's prose: the field names come from adminBotMandatoryProfileFieldLabels and the only
 * caller-supplied part is *which* of those fixed labels appear, so the text remains impossible for
 * a member or an agent to steer.
 *
 * One message rather than two when both halves are outstanding: they are two halves of the same
 * page, and a member who gets one nudge about their profile and another about their timeline reads
 * a system that does not know what it already sent.
 */
function buildProfileReminderMessage(needs: {
  missingFields: string[];
  timelineEntries?: number;
}): string {
  const lines: string[] = [];
  if (needs.missingFields.length > 0) {
    const fields = needs.missingFields
      .map(
        (key) => adminBotMandatoryProfileFieldLabels[key as AdminBotMandatoryProfileField] ?? key,
      )
      .join(", ");
    const count =
      needs.missingFields.length === 1
        ? "one required field"
        : `${needs.missingFields.length} required fields`;
    lines.push(
      `Quick reminder: your AdminBot profile is missing ${count} — ${fields}.`,
      "Open your profile page in the Control UI and fill them in — it saves as you type.",
    );
  }
  if (needs.timelineEntries !== undefined) {
    if (lines.length > 0) {
      lines.push("");
    } else {
      lines.push("Your required profile fields are complete.", "");
    }
    const remaining = Math.max(0, adminBotTimelineEntryTarget - needs.timelineEntries);
    const remainingLabel = remaining === 1 ? "entry" : "entries";
    lines.push(
      `Your term timeline has ${needs.timelineEntries} of ${adminBotTimelineEntryTarget} needed entries. ` +
        `Add ${remaining} more ${remainingLabel} on the Time Availability page: when you are ` +
        "working, when you are away, or a milestone you are aiming at.",
      "It is what the lab plans deadlines and meetings around — without it, nobody can tell " +
        "whether you are free next month.",
    );
  }
  lines.push("", "Already done? Refresh AdminBot after the change is saved.");
  return lines.join("\n");
}

const PROFILE_PHOTO_RULES_TEXT = [
  "Profile photo guidelines:",
  "- Big enough headshot.",
  "- Face is clearly visible, preferably facing front.",
  "- Background is clean (blurred, single color, or easy to make single-color using a background remover).",
].join("\n");

function buildProfilePhotoGuidelineMessage(): string {
  return [
    "Your current Slack profile photo does not yet match our profile photo guidelines.",
    PROFILE_PHOTO_RULES_TEXT,
    "",
    "These rules are because we're developing webpages and strongly recommend a professional Slack profile photo so we can include you on the teams/collaborators pages. We directly link member photos from Slack on your profile and on our lab public website.",
    "",
    "How-To if you want to take a better photo yourself:",
    "- Use portrait mode and the back camera (higher quality), and have somebody take the photo for you.",
    "- Many phones/apps can blur the background or change it to a pure color. Some members took good photos in 10 seconds using portrait mode.",
    "- Neutral backgrounds are usually better; you can use https://www.remove.bg/ to crop yourself and place yourself into a neutral background.",
    "- Usually the shot is chest-up and includes shoulders.",
    "",
    "In your AdminBot profile page, you can choose AI-based polishing for your current photo, review generated options, and apply the version you like.",
  ].join("\n");
}

// Built from the checklist definition rather than hardcoded per step, so the nudge text and the
// dashboard warning card can never describe the task differently.
function buildOnboardingNudgeMessage(step: AdminBotMemberOnboardingStep | undefined): string {
  // The same words, now a link. This text is shared by everybody pending on the step (the
  // reaction poller re-sends it verbatim), so it cannot say what one person has already done --
  // but it can at least say where the checklist is.
  const dashboard = `<${resolveAdminBotControlUiUrl()}/dashboard|AdminBot dashboard>`;
  if (!step) {
    return `You have an outstanding lab onboarding step — see your ${dashboard}.`;
  }
  const lines = [
    `Hey! 👋 If you haven't gotten to *${step.label}* yet, please take a minute to do it — it's part of your lab onboarding.`,
  ];
  if (step.detail) {
    lines.push(step.detail);
  }
  for (const bullet of step.bullets ?? []) {
    lines.push(`• ${bullet.text}`);
    for (const point of bullet.points ?? []) {
      lines.push(`    ◦ ${point}`);
    }
  }
  for (const link of step.links ?? []) {
    lines.push(`${link.label}: ${link.url}`);
  }
  // The reaction option only works because scripts/adminbot_onboarding_confirm.py polls the DM
  // for it; keep this wording and that script's CONFIRM_REACTIONS in sync.
  lines.push(
    "Already done? React to this message with ✅ and I'll record it. If not, do it now and react when you're done — thanks! 🙌",
  );
  lines.push(
    `(Reactions are picked up automatically every few hours, so the confirmation isn't instant — don't worry, it will be recorded. You can also mark it complete on your ${dashboard}.)`,
  );
  return lines.join("\n");
}

function validateLabMember(
  member: AdminBotLabMemberInput,
  privilegeLevel: AdminBotPrivilegeLevel,
  existingEmail?: string,
  deadlines?: readonly unknown[],
): string | undefined {
  if (!member.id.trim()) {
    return "member id is required";
  }
  // Optional-chained even though the type says `name` is required: the HTTP layer casts a parsed
  // JSON body straight to this type, so an absent name reaches here as undefined and used to throw
  // a TypeError out of the route as a 500 rather than answering 400.
  if (!member.name?.trim()) {
    return "member name is required";
  }
  if (
    member.cli_role !== undefined &&
    member.cli_role !== "power_user" &&
    member.cli_role !== "default"
  ) {
    return "cli_role must be power_user or default";
  }
  if (member.status && !adminBotMemberStatuses.includes(member.status)) {
    return "member status is invalid";
  }
  // Typed rather than coerced. An admin who sends "true" or 1 would otherwise store a value that
  // adminBotReceivesNudges reads as off, and the symptom would be a member who is on the list
  // according to the record and silent according to the sweeps.
  if (member.receives_nudges !== undefined && typeof member.receives_nudges !== "boolean") {
    return "member receives_nudges must be true or false";
  }
  if (member.do_not_contact !== undefined && typeof member.do_not_contact !== "boolean") {
    return "member do_not_contact must be true or false";
  }
  if (
    member.intake_form_unavailable !== undefined &&
    typeof member.intake_form_unavailable !== "boolean"
  ) {
    return "application form unavailable must be true or false";
  }
  if (
    member.map_visibility !== undefined &&
    !(ADMINBOT_MAP_VISIBILITIES as readonly unknown[]).includes(member.map_visibility)
  ) {
    return `map visibility must be one of: ${ADMINBOT_MAP_VISIBILITIES.join(", ")}`;
  }
  if (
    member.arr_reviewer_qualified !== undefined &&
    member.arr_reviewer_qualified !== null &&
    typeof member.arr_reviewer_qualified !== "boolean"
  ) {
    return "ARR reviewer qualification must be true, false, or null";
  }
  if (
    member.arr_review_capacity !== undefined &&
    member.arr_review_capacity !== null &&
    (!Number.isSafeInteger(member.arr_review_capacity) || member.arr_review_capacity < 0)
  ) {
    return "ARR review capacity must be a non-negative whole number";
  }
  const emailError = validateMemberEmail(member.email, existingEmail);
  if (emailError) {
    return emailError;
  }
  if (member.calendar_email !== undefined) {
    const calendarEmailError = validateEmailFormat(member.calendar_email, "calendar email");
    if (calendarEmailError) {
      return calendarEmailError;
    }
  }
  if (member.gmail_forwarding_address !== undefined) {
    const address = member.gmail_forwarding_address;
    const emailError = validateEmailFormat(address, "Gmail forwarding address");
    if (emailError) {
      return emailError;
    }
    if (address.trim() && !/@(?:gmail|googlemail)\.com$/iu.test(address.trim())) {
      return "Gmail forwarding address must end in @gmail.com or @googlemail.com";
    }
  }
  if (member.collaborator_subgroup !== undefined) {
    if (!adminBotExternalCollaboratorSubgroups.includes(member.collaborator_subgroup)) {
      return `member collaborator subgroup must be one of: ${adminBotExternalCollaboratorSubgroups.join(", ")}`;
    }
    // Checked against the *effective* level, so setting a subgroup on a stored external
    // collaborator works without resending privilege_level, and a same-request promotion is refused
    // rather than silently keeping a subgroup the new level has no matrix for.
    if (privilegeLevel !== "external_collaborator") {
      return "member collaborator subgroup requires privilege level external_collaborator";
    }
  }
  // Role is a closed vocabulary, not free text: the roster is filtered and reported on by role,
  // and "PhD student" / "PhD Student" / "PhD" as three distinct values made those counts lie.
  // Empty stays legal — a role nobody has recorded yet is different from a wrong one.
  //
  // Several roles are legal too, comma-joined: somebody can be a PhD student and the lab manager,
  // and every part is checked against the same vocabulary, so the counts stay honest.
  if (member.role !== undefined && member.role !== "") {
    const roles = parseAdminBotMemberRoles(member.role);
    const unknown = roles.find(
      (role) => !adminBotMemberRoles.includes(role as (typeof adminBotMemberRoles)[number]),
    );
    if (!roles.length || unknown) {
      return `member role must be one of: ${adminBotMemberRoles.join(", ")}`;
    }
  }
  // Annotation languages are a closed list for the same reason roles are: the point of the field is
  // finding every Hindi annotator, and "hindi" / "Hindi " / "Hindustani" as three values would hide
  // some of them. Empty is legal -- not every member annotates.
  if (member.annotation_languages !== undefined && member.annotation_languages !== "") {
    if (typeof member.annotation_languages !== "string") {
      return "annotation_languages must be a comma-separated string";
    }
    const languages = parseAdminBotMemberRoles(member.annotation_languages);
    const unknown = languages.find(
      (language) => !(ANNOTATION_LANGUAGE_OPTIONS as readonly string[]).includes(language),
    );
    if (!languages.length || unknown) {
      return `annotation language "${unknown ?? member.annotation_languages}" is not in the list; ask an admin to add it`;
    }
  }
  for (const field of ["twitter_followers", "linkedin_followers"] as const) {
    const count = member[field];
    if (count !== undefined && (!Number.isSafeInteger(count) || count < 0)) {
      return `${field} must be a non-negative safe integer`;
    }
  }
  if (
    member.hours_per_week !== undefined &&
    (!Number.isFinite(member.hours_per_week) ||
      member.hours_per_week < 0 ||
      member.hours_per_week > 168)
  ) {
    return "member hours per week must be between 0 and 168";
  }
  if (member.availability_doc_url !== undefined) {
    const docError = validateAvailabilityDocUrl(member.availability_doc_url);
    if (docError) {
      return docError;
    }
  }
  if (member.openreview_id !== undefined) {
    const openReviewError = validateOpenReviewId(member.openreview_id);
    if (openReviewError) {
      return openReviewError;
    }
  }
  // Free text on a record every member can read, so it needs a ceiling for the same reason
  // availability notes do: without one it is an unbounded write to the roster.
  if (member.elevator_pitch !== undefined) {
    if (typeof member.elevator_pitch !== "string") {
      return "member elevator pitch must be a string";
    }
    if (member.elevator_pitch.length > ADMINBOT_ELEVATOR_PITCH_MAX) {
      return `member elevator pitch cannot exceed ${ADMINBOT_ELEVATOR_PITCH_MAX} characters`;
    }
  }
  if (member.birthday !== undefined) {
    const birthdayError = validateBirthday(member.birthday);
    if (birthdayError) {
      return birthdayError;
    }
  }
  // Slack channel names, not ids or links: the sync writes what `users.conversations` reports, and
  // a stray "#" or a full archive URL would break the lookups that join a member to a channel.
  if (member.slack_channels !== undefined) {
    if (!Array.isArray(member.slack_channels)) {
      return "member slack channels must be a list";
    }
    for (const channel of member.slack_channels) {
      if (typeof channel !== "string" || !SLACK_CHANNEL_NAME.test(channel)) {
        return `member slack channel is invalid: ${String(channel)}`;
      }
    }
  }
  for (const spec of SOCIAL_URL_FIELDS) {
    const value = member[spec.field];
    if (value === undefined) {
      continue;
    }
    const urlError = validateSocialUrl(value, spec);
    if (urlError) {
      return urlError;
    }
  }
  return validateAvailability(member, deadlines);
}

// Every one of these is a *real* account-page shape check, not merely "is this a URL" -- a
// wrong-platform link (a GitHub URL saved as the Twitter field) or a bare domain with no handle
// fails the same way a garbage string would. Confirming the account actually *exists* is a
// liveness question, not a shape question, so it deliberately does not belong here: a live check
// means an outbound fetch on every profile save, and (per AVAILABILITY_DOC_HOSTS above) this
// service does not add fetch primitives driven by member-supplied input. The Control UI does that
// check itself, client-side, against each platform's own public API, where it costs nothing to
// get wrong and nothing to rate-limit.
type SocialUrlFieldSpec = {
  field:
    | "personal_website"
    | "avatar_url"
    | "cv_url"
    | "intake_form_url"
    | "one_on_one_folder_url"
    | "linkedin_url"
    | "twitter_url"
    | "github_url"
    | "scholar_url"
    | "acl_anthology_url";
  label: string;
  freeText?: true;
  // Omitted for personal_website/cv_url: those genuinely point anywhere the member likes.
  hosts?: Set<string>;
  path?: RegExp;
  // What to say when the host or the path rejects the value. The defaults are written for the
  // account links -- "must point to GitHub", "must be a profile URL ... with a username in the
  // path" -- and both are the wrong sentence for a field that wants a folder: a member reading
  // "must be a profile URL" about their Drive link has no way to work out that the problem is
  // having pasted a Doc. One message rather than two because for such a field the two failures are
  // the same mistake described from different ends.
  shapeMessage?: string;
  requireQueryParam?: string;
  // The field may also hold an inline `data:` image instead of a link out. Only the profile photo
  // does: the lab runs no object storage, so an uploaded picture is stored on the record itself
  // (see the Control UI's own upload control, which reads the file and sends a data URL). Without
  // this, every upload failed the https check below and the whole feature was inert.
  allowInlineImage?: true;
};

// Raster types only, and never image/svg+xml: an SVG is a document that can carry script, and this
// value is handed straight to an <img src> in the Control UI.
const INLINE_IMAGE_PATTERN =
  /^data:image\/(?:png|jpeg|jpg|gif|webp);base64,([A-Za-z0-9+/]+={0,2})$/;

// Matches MAX_AVATAR_BYTES in the Control UI's upload control. The client already refuses a larger
// file; this is the same limit enforced where it counts, against the decoded bytes rather than the
// ~33%-larger base64 text.
const MAX_INLINE_IMAGE_BYTES = 512 * 1024;

/** Validates an inline image payload, returning an error message when it is not storable. */
function validateInlineImage(value: string, spec: SocialUrlFieldSpec): string | undefined {
  const match = INLINE_IMAGE_PATTERN.exec(value);
  if (!match) {
    return `${spec.label} must be a PNG, JPEG, GIF, or WebP image`;
  }
  const base64 = match[1] ?? "";
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  const decodedBytes = Math.floor((base64.length * 3) / 4) - padding;
  if (decodedBytes > MAX_INLINE_IMAGE_BYTES) {
    return `${spec.label} must be ${Math.floor(MAX_INLINE_IMAGE_BYTES / 1024)} KB or smaller`;
  }
  return undefined;
}

const SOCIAL_URL_FIELDS: SocialUrlFieldSpec[] = [
  {
    field: "acl_anthology_url",
    label: "ACL Anthology",
    hosts: new Set(["aclanthology.org"]),
    path: /^\/people\/[A-Za-z0-9_-]+\/?$/u,
    shapeMessage: "ACL Anthology link must be a profile URL (https://aclanthology.org/people/...)",
  },
  { field: "personal_website", label: "personal website" },
  { field: "avatar_url", label: "profile photo", allowInlineImage: true },
  { field: "cv_url", label: "CV", freeText: true },
  {
    // A member's own intake answers. Google Forms hands each respondent a link to their single
    // submitted response, so the host is fixed and the path is always a /forms/ route -- checking
    // that much stops a stray link being filed here, without pretending to know the response id.
    field: "intake_form_url",
    label: "intake form answers",
    hosts: new Set(["docs.google.com"]),
    path: /^\/forms\/.+/u,
  },
  {
    // A Drive *folder*, which is a narrower shape than "a Google link": /drive/folders/<id>, or the
    // /drive/u/<n>/folders/<id> form the address bar shows when somebody is signed into more than
    // one Google account. A Docs URL, a Sheets URL and a shared-drive file all fail here, which is
    // the point -- see the field note in contracts/actions.ts.
    field: "one_on_one_folder_url",
    label: "1:1 folder",
    hosts: new Set(["drive.google.com"]),
    path: /^\/drive\/(?:u\/\d+\/)?folders\/[A-Za-z0-9_-]+\/?$/u,
    shapeMessage:
      "1:1 folder link must be a Google Drive folder (drive.google.com/drive/folders/...), not a document",
  },
  {
    field: "github_url",
    label: "GitHub",
    freeText: true,
  },
  {
    field: "twitter_url",
    label: "Twitter/X",
    hosts: new Set(["twitter.com", "www.twitter.com", "x.com", "www.x.com"]),
    path: /^\/[A-Za-z0-9_]{1,15}\/?$/u,
  },
  {
    field: "linkedin_url",
    label: "LinkedIn",
    hosts: new Set(["linkedin.com", "www.linkedin.com"]),
    path: /^\/in\/[A-Za-z0-9\-_%]+\/?$/u,
  },
  {
    field: "scholar_url",
    label: "Google Scholar",
    hosts: new Set(["scholar.google.com"]),
    path: /^\/citations\/?$/u,
    requireQueryParam: "user",
  },
];

function validateSocialUrl(value: unknown, spec: SocialUrlFieldSpec): string | undefined {
  if (typeof value !== "string") {
    return `${spec.label} link must be a string`;
  }
  const trimmed = value.trim();
  // Empty clears the link.
  if (!trimmed) {
    return undefined;
  }
  if (spec.freeText) {
    if (trimmed.length > 2000) {
      return `${spec.label} cannot exceed 2000 characters`;
    }
    if (/^(?:javascript|data|vbscript):/iu.test(trimmed)) {
      return `${spec.label} contains an unsafe URL scheme`;
    }
    return undefined;
  }
  if (trimmed.startsWith("data:")) {
    return spec.allowInlineImage
      ? validateInlineImage(trimmed, spec)
      : `${spec.label} link must use https`;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return `${spec.label} link must be a valid URL`;
  }
  if (parsed.protocol !== "https:") {
    return `${spec.label} link must use https`;
  }
  if (spec.hosts && !spec.hosts.has(parsed.hostname)) {
    return spec.shapeMessage ?? `${spec.label} link must point to ${spec.label}`;
  }
  if (spec.path && !spec.path.test(parsed.pathname)) {
    return (
      spec.shapeMessage ??
      `${spec.label} link must be a profile URL (e.g. a page with a username in the path)`
    );
  }
  if (spec.requireQueryParam && !parsed.searchParams.has(spec.requireQueryParam)) {
    return `${spec.label} link must include a ${spec.requireQueryParam} parameter`;
  }
  return undefined;
}

// OpenReview tilde ids look like "~First_Last1": a letter, then letters/digits/underscores/dots,
// ending in the disambiguating digit OpenReview appends. Rejecting the shape here is cheap and
// catches "pasted the profile URL instead of the id" before it reaches the reviewing-cycle
// automation that matches submissions against this field.
// Hyphens and non-ASCII letters are both ordinary in real ids -- "~Tung-Yu_Wu1",
// "~Emilia_Wiśnios1" -- and the old ASCII-only, hyphen-free pattern rejected them, which silently
// cost those members the field. Still anchored on the tilde and the trailing disambiguation digit,
// which are the parts OpenReview actually guarantees.
const SLACK_CHANNEL_NAME = /^[a-z0-9][a-z0-9._-]{0,79}$/u;
const OPENREVIEW_ID = /^~\p{L}[\p{L}\p{N}_.-]*[0-9]$/u;

function validateOpenReviewId(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return "openreview id must be a string";
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }
  if (!OPENREVIEW_ID.test(trimmed)) {
    return 'openreview id must look like "~First_Last1" (see the "id" in your OpenReview profile URL)';
  }
  return undefined;
}

const EMAIL_FORMAT = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;

function validateEmailFormat(value: unknown, label: string): string | undefined {
  if (typeof value !== "string") {
    return `${label} must be a string`;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }
  if (!EMAIL_FORMAT.test(trimmed)) {
    return `${label} must be a valid email address`;
  }
  return undefined;
}

// A cs.toronto.edu address is preferred, not required.
//
// This used to refuse anything else outright for anyone who was not an external collaborator, on
// the reasoning that the department directory is what every Slack/paper/reimbursement flow keys a
// member by. In practice that is not what the roster is: lab members arrive with a CMU or an ETH
// address and work here for months before a departmental account exists -- and refusing to store
// the only address the lab actually has for them left the record blank, which is strictly worse
// than storing the address that works.
//
// "Preferred" is still honoured where it means something: `vectorRosterEmail` picks the
// cs.toronto.edu address when a member carries one, falling back to whatever else is on file, and
// the onboarding mail asks people to get one. Nothing depends on the domain for correctness.
//
// Only a genuinely new or changed value is checked -- re-saving an unrelated field on an
// already-stored member must not start failing over a value nobody is touching.
function validateMemberEmail(
  value: string | undefined,
  existingEmail: string | undefined,
): string | undefined {
  if (value === undefined || value === existingEmail) {
    return undefined;
  }
  // Format only. The old domain rule short-circuited before any format check for external
  // collaborators, so their addresses were never validated at all; this closes that quietly.
  return validateEmailFormat(value, "member email");
}

// The availability importer fetches this URL server-side with the AdminBot's own Google
// credentials, so it is restricted to the hosts the Drive tooling can actually read. Without the
// allowlist a self-editable profile field would become a fetch primitive aimed at any host.
const AVAILABILITY_DOC_HOSTS = new Set(["docs.google.com", "drive.google.com"]);

function validateAvailabilityDocUrl(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return "availability doc url must be a string";
  }
  const trimmed = value.trim();
  // Empty clears the link; the importer simply skips members without one.
  if (!trimmed) {
    return undefined;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return "availability doc url must be a valid URL";
  }
  if (parsed.protocol !== "https:") {
    return "availability doc url must use https";
  }
  if (!AVAILABILITY_DOC_HOSTS.has(parsed.hostname)) {
    return "availability doc url must be a Google Docs or Drive link";
  }
  return undefined;
}

// Members are stored as one JSON blob, so an unbounded array here would bloat every
// read of the roster. The cap is deliberately far above any real schedule.
const MAX_AVAILABILITY_ROWS = 200;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/u;

// A calendar date with no time part; parsed as UTC so a server timezone can never
// shift a row onto the neighbouring day.
function parseIsoDate(value: string): number {
  if (!ISO_DATE.test(value)) {
    return Number.NaN;
  }
  return Date.parse(`${value}T00:00:00Z`);
}

function validateDateRange(row: { start: string; end: string }, label: string): string | undefined {
  const start = parseIsoDate(row.start);
  const end = parseIsoDate(row.end);
  if (!Number.isFinite(start) || !Number.isFinite(end)) {
    return `${label} dates must be YYYY-MM-DD`;
  }
  if (start > end) {
    return `${label} start date must not be after its end date`;
  }
  return undefined;
}

// Supporting links on a schedule row or milestone. Deliberately stricter than "is a URL": these
// are rendered as anchors in the Control UI, so anything but https is refused outright rather than
// left for the renderer to decide about. Unlike availability_doc_url this is not restricted to
// Google — a syllabus or a project board can live anywhere.
function validateExternalLink(value: unknown, label: string): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string") {
    return `${label} link must be a string`;
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return `${label} link must be a valid URL`;
  }
  if (parsed.protocol !== "https:") {
    return `${label} link must use https`;
  }
  return undefined;
}

function validateLabel(value: unknown, label: string): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string") {
    return `${label} must be a string`;
  }
  if (value.length > ADMINBOT_MAX_LABEL_LENGTH) {
    return `${label} cannot exceed ${ADMINBOT_MAX_LABEL_LENGTH} characters`;
  }
  return undefined;
}

/**
 * The optional wall-clock half of a dated deadline: "HH:MM" plus the zone it is read in.
 *
 * The pair is validated together because neither half is usable alone. A time with no zone is the
 * failure this field exists to prevent -- a member in Toronto typing "23:59" for a deadline set in
 * Anywhere-on-Earth is off by seventeen hours, and storing the number without the zone makes that
 * mistake unrecoverable rather than merely made. Storing a zone with no time is harmless but
 * meaningless, so it is refused too rather than kept as a value nothing ever reads.
 */
function validateDeadlineClock(
  time: unknown,
  timezone: unknown,
  label: string,
): string | undefined {
  if (time === undefined && timezone === undefined) {
    return undefined;
  }
  if (time !== undefined && typeof time !== "string") {
    return `${label} time must be a string`;
  }
  if (timezone !== undefined && typeof timezone !== "string") {
    return `${label} time zone must be a string`;
  }
  if (typeof time !== "string" || !ADMINBOT_DEADLINE_TIME_PATTERN.test(time)) {
    return `${label} time must be HH:MM`;
  }
  if (typeof timezone !== "string" || !timezone.trim()) {
    return `${label} time zone is required when a time is given`;
  }
  if (!isAdminBotTimezone(timezone)) {
    return `${label} time zone is not a known IANA zone`;
  }
  return undefined;
}

/**
 * Expenses a member plans to claim back. Rough by design -- the PI is estimating a budget, not
 * approving a claim -- so only the category and a description are required; the amount, currency
 * and the PI's words may follow once the member has them.
 */
function validateFinancialSupportNeeds(member: AdminBotLabMemberInput): string | undefined {
  const rows = member.financial_support_needs;
  if (rows === undefined) {
    return undefined;
  }
  if (!Array.isArray(rows)) {
    return "financial support needs must be a list";
  }
  if (rows.length > ADMINBOT_MAX_FINANCIAL_SUPPORT_ROWS) {
    return `financial support needs cannot exceed ${ADMINBOT_MAX_FINANCIAL_SUPPORT_ROWS} rows`;
  }
  for (const row of rows) {
    if (!row || typeof row !== "object") {
      return "each financial support need must be an object";
    }
    if (!(adminBotFinancialSupportCategories as readonly unknown[]).includes(row.category)) {
      return `financial support category must be one of: ${adminBotFinancialSupportCategories.join(", ")}`;
    }
    if (typeof row.description !== "string" || !row.description.trim()) {
      return "financial support description is required";
    }
    for (const [key, label] of [
      ["description", "description"],
      ["pi_permission", "PI permission"],
    ] as const) {
      const value = row[key];
      if (value === undefined) {
        continue;
      }
      if (typeof value !== "string") {
        return `financial support ${label} must be text`;
      }
      if (value.length > ADMINBOT_MAX_FINANCIAL_SUPPORT_TEXT) {
        return `financial support ${label} cannot exceed ${ADMINBOT_MAX_FINANCIAL_SUPPORT_TEXT} characters`;
      }
    }
    if (
      row.amount !== undefined &&
      (typeof row.amount !== "number" || !Number.isFinite(row.amount) || row.amount < 0)
    ) {
      return "financial support amount must be a number of zero or more";
    }
    if (row.currency !== undefined && row.currency !== "" && !/^[A-Z]{3}$/.test(row.currency)) {
      return "financial support currency must be a three-letter code such as USD";
    }
  }
  return undefined;
}

/**
 * Trips, validated like the other dated lists plus the two rules that are theirs alone.
 *
 * A city is required because a trip with no place is indistinguishable from time off, and the
 * timezone -- when given -- has to be a real IANA zone, since everything downstream feeds it
 * straight to Intl and a typo would otherwise surface as a silently missing local time.
 */
function validateTrips(member: AdminBotLabMemberInput): string | undefined {
  if (member.trips === undefined) {
    return undefined;
  }
  if (!Array.isArray(member.trips)) {
    return "member trips must be a list";
  }
  if (member.trips.length > MAX_AVAILABILITY_ROWS) {
    return `member trips cannot exceed ${MAX_AVAILABILITY_ROWS} rows`;
  }
  for (const row of member.trips) {
    if (!Number.isFinite(parseIsoDate(row?.start)) || !Number.isFinite(parseIsoDate(row?.end))) {
      return "trip start and end must be YYYY-MM-DD";
    }
    if (row.end < row.start) {
      return "trip end cannot be before its start";
    }
    if (typeof row.city !== "string" || !row.city.trim()) {
      return "trip city is required";
    }
    const cityError = validateLabel(row.city, "trip city");
    if (cityError) {
      return cityError;
    }
    if (row.timezone !== undefined && row.timezone !== "" && !isAdminBotTimezone(row.timezone)) {
      return "trip time zone is not a known IANA zone";
    }
    const linkError = validateExternalLink(row.link, "trip");
    if (linkError) {
      return linkError;
    }
  }
  return undefined;
}

/**
 * The list of snapshot deadlines a member has dismissed.
 *
 * Bounded like every other member-supplied list, and each entry length-checked like a label: these
 * are venue names copied off the bundled snapshot, and without a ceiling the field is an unbounded
 * write on a record every admin reads.
 */
function validateDismissedDeadlines(member: AdminBotLabMemberInput): string | undefined {
  if (member.dismissed_deadlines === undefined) {
    return undefined;
  }
  if (!Array.isArray(member.dismissed_deadlines)) {
    return "member dismissed deadlines must be a list";
  }
  if (member.dismissed_deadlines.length > MAX_AVAILABILITY_ROWS) {
    return `member dismissed deadlines cannot exceed ${MAX_AVAILABILITY_ROWS} rows`;
  }
  for (const entry of member.dismissed_deadlines) {
    if (typeof entry !== "string" || !entry.trim()) {
      return "dismissed deadline names must be non-empty strings";
    }
    const labelError = validateLabel(entry, "dismissed deadline");
    if (labelError) {
      return labelError;
    }
  }
  return undefined;
}

function validateMilestones(
  member: AdminBotLabMemberInput,
  deadlines?: readonly unknown[],
): string | undefined {
  if (member.milestones === undefined) {
    return undefined;
  }
  if (!Array.isArray(member.milestones)) {
    return "member milestones must be a list";
  }
  if (member.milestones.length > MAX_AVAILABILITY_ROWS) {
    return `member milestones cannot exceed ${MAX_AVAILABILITY_ROWS} rows`;
  }
  for (const row of member.milestones) {
    if (!Number.isFinite(parseIsoDate(row?.date))) {
      return "milestone date must be YYYY-MM-DD";
    }
    // A milestone with no label is an unexplained mark on someone's timeline.
    if (typeof row.label !== "string" || !row.label.trim()) {
      return "milestone label is required";
    }
    const labelError = validateLabel(row.label, "milestone label");
    if (labelError) {
      return labelError;
    }
    if (
      row.deadline_id !== undefined &&
      (typeof row.deadline_id !== "string" || !isDeadlineMilestoneId(row.deadline_id, deadlines))
    ) {
      return "milestone deadline_id must identify a deadline-board entry";
    }
    const linkError = validateExternalLink(row.link, "milestone");
    if (linkError) {
      return linkError;
    }
    const clockError = validateDeadlineClock(row.time, row.timezone, "milestone");
    if (clockError) {
      return clockError;
    }
  }
  return undefined;
}

// The overall note is prose, so the only rules are that it is prose and that it stays a note. The
// ceiling matches the profile page's paragraph controls; without one, a free-text field on a record
// served to every admin is an unbounded write.
const MAX_AVAILABILITY_NOTES_LENGTH = 2000;

function validateAvailability(
  member: AdminBotLabMemberInput,
  deadlines?: readonly unknown[],
): string | undefined {
  if (member.availability_notes !== undefined) {
    if (typeof member.availability_notes !== "string") {
      return "member availability notes must be a string";
    }
    if (member.availability_notes.length > MAX_AVAILABILITY_NOTES_LENGTH) {
      return `member availability notes cannot exceed ${MAX_AVAILABILITY_NOTES_LENGTH} characters`;
    }
  }
  if (member.availability !== undefined) {
    if (!Array.isArray(member.availability)) {
      return "member availability must be a list";
    }
    if (member.availability.length > MAX_AVAILABILITY_ROWS) {
      return `member availability cannot exceed ${MAX_AVAILABILITY_ROWS} rows`;
    }
    for (const row of member.availability) {
      const rangeError = validateDateRange(row, "availability");
      if (rangeError) {
        return rangeError;
      }
      if (
        !Number.isFinite(row.hours_per_week) ||
        row.hours_per_week < 0 ||
        row.hours_per_week > 168
      ) {
        return "availability hours per week must be between 0 and 168";
      }
      const linkError = validateExternalLink(row.link, "availability");
      if (linkError) {
        return linkError;
      }
    }
  }
  if (member.time_off !== undefined) {
    if (!Array.isArray(member.time_off)) {
      return "member time off must be a list";
    }
    if (member.time_off.length > MAX_AVAILABILITY_ROWS) {
      return `member time off cannot exceed ${MAX_AVAILABILITY_ROWS} rows`;
    }
    for (const row of member.time_off) {
      const rangeError = validateDateRange(row, "time off");
      if (rangeError) {
        return rangeError;
      }
      if (!adminBotTimeOffKinds.includes(row.kind)) {
        return "time off kind is invalid";
      }
      if (row.availability !== "none" && row.availability !== "partial") {
        return "time off availability must be none or partial";
      }
      if (row.hours_per_week !== undefined) {
        if (
          !Number.isFinite(row.hours_per_week) ||
          row.hours_per_week < 0 ||
          row.hours_per_week > 168
        ) {
          return "time off hours per week must be between 0 and 168";
        }
        // Hours on a whole-day row would be two answers to the same question, and the chart
        // reads the whole-day flag first -- so the number would be stored and never shown.
        if (row.availability === "none") {
          return "time off hours per week applies only to partial availability";
        }
      }
      const labelError = validateLabel(row.label, "time off label");
      if (labelError) {
        return labelError;
      }
      const linkError = validateExternalLink(row.link, "time off");
      if (linkError) {
        return linkError;
      }
    }
  }
  return (
    validateMilestones(member, deadlines) ??
    validateTrips(member) ??
    validateDismissedDeadlines(member) ??
    validateFinancialSupportNeeds(member)
  );
}

// availability_updated_at is server-owned: it moves only when the schedule content
// actually changes, so an unrelated profile save (name, website) does not reset the
// staleness badge and mask a member who has stopped updating their hours.
function availabilityStamp(
  existing: AdminBotLabMember | undefined,
  member: AdminBotLabMemberInput,
  now: string,
): { availability_updated_at?: string } {
  const previous = existing?.availability_updated_at;
  const touched =
    (member.availability !== undefined &&
      stableJson(member.availability) !== stableJson(existing?.availability)) ||
    (member.time_off !== undefined &&
      stableJson(member.time_off) !== stableJson(existing?.time_off));
  if (touched) {
    return { availability_updated_at: now };
  }
  return previous ? { availability_updated_at: previous } : {};
}

/**
 * Trims a venue list and drops the entries that cannot identify a venue.
 *
 * A blank id is silently dropped rather than rejected: the settings form submits its rows as a
 * block, so a half-typed row an admin has not finished is a normal intermediate state, not an
 * error worth refusing the whole save for.
 */
function normalizeVenueSources(sources: AdminBotVenueSource[]): AdminBotVenueSource[] {
  const seen = new Set<string>();
  return sources.flatMap((source) => {
    const id = source.id?.trim() ?? "";
    if (!id || seen.has(id)) {
      return [];
    }
    seen.add(id);
    return [{ id, label: source.label?.trim() || id }];
  });
}

function validateSettings(settings: AdminBotSettingsInput): string | undefined {
  if (Object.hasOwn(settings, "maintenance_notice")) {
    return "Use the maintainer announcements route to change the website notice.";
  }
  if (
    settings.activeness_enabled !== undefined &&
    typeof settings.activeness_enabled !== "boolean"
  ) {
    return "activeness enabled must be true or false";
  }
  if (
    settings.one_on_one_folder_check_enabled !== undefined &&
    typeof settings.one_on_one_folder_check_enabled !== "boolean"
  ) {
    return "1:1 folder check enabled must be true or false";
  }
  if (
    settings.activeness_exempt_member_ids !== undefined &&
    (!Array.isArray(settings.activeness_exempt_member_ids) ||
      settings.activeness_exempt_member_ids.some((id) => typeof id !== "string"))
  ) {
    return "activeness exempt member ids must be a list of member ids";
  }
  if (
    settings.public_channel_inactivity_enabled !== undefined &&
    typeof settings.public_channel_inactivity_enabled !== "boolean"
  ) {
    return "public channel inactivity enabled must be true or false";
  }
  if (
    settings.public_channel_inactivity_days !== undefined &&
    (typeof settings.public_channel_inactivity_days !== "number" ||
      !Number.isInteger(settings.public_channel_inactivity_days) ||
      settings.public_channel_inactivity_days < PUBLIC_CHANNEL_INACTIVITY_MIN_DAYS ||
      settings.public_channel_inactivity_days > PUBLIC_CHANNEL_INACTIVITY_MAX_DAYS)
  ) {
    return `public channel inactivity days must be a whole number from ${PUBLIC_CHANNEL_INACTIVITY_MIN_DAYS} to ${PUBLIC_CHANNEL_INACTIVITY_MAX_DAYS}`;
  }
  if (
    settings.public_channel_inactivity_exempt_channels !== undefined &&
    (!Array.isArray(settings.public_channel_inactivity_exempt_channels) ||
      settings.public_channel_inactivity_exempt_channels.some((name) => typeof name !== "string"))
  ) {
    return "public channel inactivity exempt channels must be a list of channel names";
  }
  const policyProblem = validateEngagementPolicyOverrides(settings.engagement_policy);
  if (policyProblem) {
    return policyProblem;
  }
  if (
    settings.group_meeting_weekday !== undefined &&
    (!Number.isInteger(settings.group_meeting_weekday) ||
      settings.group_meeting_weekday < 0 ||
      settings.group_meeting_weekday > 6)
  ) {
    return "group meeting weekday must be 0 (Sunday) to 6 (Saturday)";
  }
  if (
    settings.group_meeting_time !== undefined &&
    settings.group_meeting_time.trim() !== "" &&
    !/^\d{1,2}:\d{2}$/u.test(settings.group_meeting_time.trim())
  ) {
    // Refused rather than defaulted: a time the parser cannot read would silently fall back to
    // the compiled-in one, which is a reminder going out at a time nobody chose.
    return "group meeting time must look like 09:30";
  }
  if (settings.group_meeting_timezone !== undefined && settings.group_meeting_timezone.trim()) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: settings.group_meeting_timezone.trim() });
    } catch {
      return "group meeting timezone must be an IANA name like America/Toronto";
    }
  }
  if (
    settings.paper_escalation_business_days !== undefined &&
    (!Number.isInteger(settings.paper_escalation_business_days) ||
      settings.paper_escalation_business_days < 1)
  ) {
    return "paper escalation business days must be a positive integer";
  }
  if (
    settings.meeting_minimum_minutes !== undefined &&
    (!Number.isInteger(settings.meeting_minimum_minutes) || settings.meeting_minimum_minutes < 0)
  ) {
    // Zero is meaningful — it means list everything — so this floor is 0, not 1.
    return "meeting minimum minutes must be a non-negative integer";
  }
  if (
    settings.cv_recency_window_months !== undefined &&
    (!Number.isInteger(settings.cv_recency_window_months) ||
      settings.cv_recency_window_months < 1 ||
      // A window past five years stops separating news from history at all, which is the only
      // job this setting has.
      settings.cv_recency_window_months > 60)
  ) {
    return "cv recency window months must be a whole number between 1 and 60";
  }
  if (settings.rec_letter_reminder_cc_emails !== undefined) {
    if (!Array.isArray(settings.rec_letter_reminder_cc_emails)) {
      return "rec letter reminder cc emails must be a list";
    }
    for (const address of settings.rec_letter_reminder_cc_emails) {
      const problem = validateEmailFormat(address, "rec letter reminder cc email");
      if (problem) {
        return problem;
      }
    }
  }
  const applicantLastReviewedAt = normalizeOptionalString(settings.applicant_last_reviewed_at);
  if (applicantLastReviewedAt && Number.isNaN(Date.parse(applicantLastReviewedAt))) {
    return "applicant last reviewed at must be an ISO timestamp";
  }
  return undefined;
}

/** Trimmed, blank-free, order preserved. Author order decides who the stage nudges go to. */
function normalizeNameList(values: readonly string[] | undefined): string[] {
  return (values ?? []).map((value) => value.trim()).filter(Boolean);
}

export function validatePaper(paper: AdminBotPaperRecordInput): string | undefined {
  if (!paper.id.trim()) {
    return "paper id is required";
  }
  if (!paper.title.trim()) {
    return "paper title is required";
  }
  if (paper.author_links !== undefined && !Array.isArray(paper.author_links)) {
    return "author links must be a list";
  }
  // An explicit empty picker list is an invalid edit, not a request to restore old names.
  const namedAuthors =
    paper.author_links !== undefined
      ? paper.author_links.filter((link) => link.name?.trim()).length
      : normalizeNameList(paper.authors).length;
  if (namedAuthors === 0) {
    return "paper authors are required";
  }
  // Refused rather than rewritten. The alias becomes the project's Slack channel name, so an
  // author who typed something that cannot be one has to be told now -- not discover afterwards
  // what the lab called their channel. Blank is fine: the alias is optional on an existing paper,
  // and only the creation form insists on one.
  if (paper.alias !== undefined && String(paper.alias).trim()) {
    if (!adminBotNormalizePaperAlias(paper.alias)) {
      return `paper alias must be letters, digits and hyphens, ${adminBotPaperAliasMaxLength} characters or fewer`;
    }
  }
  if (paper.started_on !== undefined && String(paper.started_on).trim()) {
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(String(paper.started_on).trim())) {
      return "project start date must look like 2026-09-01";
    }
  }
  if (paper.feedback_givers && !Array.isArray(paper.feedback_givers)) {
    return "feedback givers must be a list of names";
  }
  if (paper.author_roles !== undefined && typeof paper.author_roles !== "string") {
    return "author roles must be a paragraph of text";
  }
  if (
    paper.venue_decision !== undefined &&
    !adminBotPaperVenueDecisions.includes(paper.venue_decision)
  ) {
    return "venue decision must be pending, accept or reject";
  }
  const acceptedVenueError = validateLabel(paper.accepted_venue, "accepted venue");
  if (acceptedVenueError) {
    return acceptedVenueError;
  }
  if (
    paper.accepted_year !== undefined &&
    (paper.accepted_year as unknown) !== "" &&
    (!Number.isInteger(paper.accepted_year) ||
      paper.accepted_year < 2000 ||
      paper.accepted_year > 2100)
  ) {
    return "accepted year must be a whole number between 2000 and 2100";
  }
  if (
    paper.is_archival !== undefined &&
    (paper.is_archival as unknown) !== "" &&
    typeof paper.is_archival !== "boolean"
  ) {
    return "archival status must be true, false or blank";
  }
  if (
    paper.presentation_type !== undefined &&
    (paper.presentation_type as unknown) !== "" &&
    !adminBotPaperPresentationTypes.includes(paper.presentation_type)
  ) {
    return `presentation type must be one of ${adminBotPaperPresentationTypes.join(", ")}`;
  }
  return undefined;
}

function mergeAccessGrants(
  defaults: AdminBotAccessGrant[],
  overrides: AdminBotAccessGrant[] | undefined,
): AdminBotAccessGrant[] {
  const byService = new Map(defaults.map((grant) => [grant.service, grant]));
  for (const override of overrides ?? []) {
    byService.set(override.service, override);
  }
  return [...byService.values()].toSorted((left, right) =>
    left.service.localeCompare(right.service),
  );
}

function normalizeSlackChannelName(value: string): string {
  return value
    .trim()
    .replace(/^#/u, "")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/gu, "-")
    .replace(/-+/gu, "-")
    .replace(/(^-|-$)/gu, "");
}

function evaluateSlackChannelName(params: {
  channelName: string;
  purpose?: string;
  topic?: string;
}): { valid: boolean; expectedPrefix: SlackChannelNamingPrefix; suggestedName: string } {
  const normalized = normalizeSlackChannelName(params.channelName);
  const valid = SLACK_CHANNEL_NAME_RE.test(normalized);
  const expectedPrefix = inferSlackChannelPrefix({
    channelName: normalized,
    purpose: params.purpose,
    topic: params.topic,
  });
  const remainder = SLACK_CHANNEL_NAME_ALLOWED_PREFIXES.some((prefix) =>
    normalized.startsWith(`${prefix}-`),
  )
    ? normalized.replace(/^[a-z]+-/u, "")
    : normalized;
  const base = remainder || "untitled";
  const suggestedName = `${expectedPrefix}-${base}`
    .replace(/[^a-z0-9-]+/gu, "-")
    .replace(/-+/gu, "-");
  return {
    valid,
    expectedPrefix,
    suggestedName: SLACK_CHANNEL_NAME_RE.test(suggestedName)
      ? suggestedName
      : `${expectedPrefix}-channel`,
  };
}

function inferSlackChannelPrefix(params: {
  channelName: string;
  purpose?: string;
  topic?: string;
}): SlackChannelNamingPrefix {
  const basis = [params.channelName, params.purpose, params.topic]
    .map((part) => part?.toLowerCase() ?? "")
    .join(" ");
  if (/\b(student|students|phd|master|msc|undergrad)\b/u.test(basis)) {
    return "students";
  }
  if (/\b(meeting|sync|standup|seminar|reading)\b/u.test(basis)) {
    return "meeting";
  }
  if (/\b(group|toronto|location|cohort|team)\b/u.test(basis)) {
    return "group";
  }
  if (/\b(lab|logistics|question|opportunit|lunch)\b/u.test(basis)) {
    return "lab";
  }
  if (/\b(food|music|sport|social|fun|casual)\b/u.test(basis)) {
    return "etc";
  }
  return "proj";
}

function normalizeOptionalString(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed || undefined;
}

function hasApproval(
  approvals: AdminBotApprovalRequest[],
  request: AdminBotApprovalRequest,
): boolean {
  return approvals.some(
    (approval) =>
      approval.payload_hash === request.payload_hash &&
      approverIdentity(approval) === approverIdentity(request),
  );
}

// The approver's member id is the identity; the role is only the permission that let them in.
// Falling back to the role keeps pre-identity audit rows countable as one approver.
function approverIdentity(approval: AdminBotApprovalRequest): string {
  return approval.approver_id?.trim() || `role:${approval.approver_role}`;
}

function distinctApprovers(approvals: AdminBotApprovalRequest[]): number {
  return new Set(approvals.map(approverIdentity)).size;
}

function stableJson(value: unknown): string {
  return JSON.stringify(sortForStableJson(value));
}

function sortForStableJson(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortForStableJson);
  }
  if (!value || typeof value !== "object") {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([, entryValue]) => entryValue !== undefined)
      .toSorted(([left], [right]) => left.localeCompare(right))
      .map(([key, entryValue]) => [key, sortForStableJson(entryValue)]),
  );
}

function retentionCutoffIso(retentionDays: number): string {
  return new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000).toISOString();
}

/** A member the audit window has nothing for. Shared so every such row is the same object shape. */
const EMPTY_ACTIVITY: AdminBotMemberActivityCounts = {
  logins: 0,
  profile_edits: 0,
  paper_updates: 0,
};

/**
 * Somebody the lab would still chase about their own record.
 *
 * Two fields, because the lab writes "has left" in two places and they do not agree. `status` is
 * AdminBot's own flag, set by an admin on the member page. `member_type` is the spreadsheet's
 * Member Type column, imported verbatim, and it is the one the lab actually maintains -- on the
 * current roster 22 people are alumni there while only 2 carry `status: "alumni"`, and not one
 * person has both. Reading `status` alone left all 22 in every sweep and in the adoption columns,
 * which is a reminder to somebody who left months ago.
 *
 * Either saying alumni is enough. The failure this guards against is chasing a person who has
 * gone, and neither field is authoritative enough to override the other.
 */
function isActiveRosterMember(member: AdminBotLabMember): boolean {
  if (member.status === "alumni" || member.status === "external") {
    return false;
  }
  return !adminBotIsAlumniType(member.member_type);
}

/** See bulkMemberWriteSeconds. Distinct members written in one second before it reads as a sync. */
const BULK_MEMBER_WRITE_THRESHOLD = 5;

export type AdminBotReimbursementSubmitResult =
  | { status: "pending_approval"; proposal_id: string; to: string; reply_to: string }
  | { status: "use_concur"; instructions: string };

/**
 * What an internal DCS claimant does instead of mailing a package, from the lab's UofT
 * reimbursement guide: the claim goes through Concur, and the finance contact is told the report
 * reference so it can be found.
 */
const DCS_INTERNAL_CONCUR_STEPS = [
  "For CAD direct deposit only. For USD, email the signed DCS form to Finance for a cheque. Ask Finance about other currencies.",
  ...CONCUR_STEPS,
  "If you are unsure whether you are internal or external, ask the DCS finance contact before filing.",
  "AdminBot's check is not finance approval.",
].join("\n");

/**
 * Whether the claimant named in generated forms is the signed-in member.
 *
 * An address match is decisive: any address on the record (login, calendar, correspondence, or one
 * remembered from a merge) is issued to this person. A name match also counts, after the same
 * normalization the roster uses, because claimants often put a personal address on the form; the
 * admin who approves the proposal is the second look for the rare shared name.
 */
export function reimbursementClaimantIsMember(
  member: {
    name: string;
    preferred_name?: string;
    email?: string;
    calendar_email?: string;
    correspondence_email?: string;
    alternate_emails?: string[];
  },
  claimantName: string,
  claimantEmail: string,
): boolean {
  const email = claimantEmail.trim().toLowerCase();
  const emails = [
    ...memberOwnEmails({ id: "", ...member }),
    ...(member.alternate_emails ?? []).map((entry) => entry.trim().toLowerCase()),
  ];
  if (email && emails.includes(email)) {
    return true;
  }
  const name = normalizePersonName(claimantName);
  return (
    name.length > 0 &&
    [member.name, member.preferred_name].some(
      (candidate) => candidate !== undefined && normalizePersonName(candidate) === name,
    )
  );
}

/**
 * The covering note.
 *
 * Deliberately short and factual. The office needs to know whose claim it is, what it is for, what
 * is attached and who to answer -- everything else they will read off the forms, and a longer mail
 * is a longer thing to skim before finding the one number they wanted.
 */
function reimbursementSubmissionBody(params: {
  memberName: string;
  funder: AdminBotReimbursementFunder;
  label: string;
  replyTo: string;
  attachments: string[];
}): string {
  const office =
    params.funder === "MPI-IS" ? "MPI IS" : "the Department of Computer Science finance office";
  return [
    `Dear ${office === "MPI IS" ? "colleagues" : "Gizelda"},`,
    "",
    `Please find attached ${params.memberName}'s reimbursement claim for ${params.label}.`,
    "",
    "Attached:",
    ...params.attachments.map((name) => `  - ${name}`),
    "",
    `${params.memberName} is on reply-to (${params.replyTo}) and is the person to ask about anything in the claim.`,
    "",
    "Sent by AdminBot on their behalf.",
  ].join("\n");
}
