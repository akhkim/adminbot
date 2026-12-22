/**
 * In-memory service store.
 *
 * The reference implementation of AdminBotServiceStore, used by tests and by any run without a
 * SQLite path. The persistent implementation lives in store/sqlite.ts; both satisfy the same
 * interface, so the service never knows which one it has.
 */
import { cvEntryKey } from "../contracts/actions.js";
import type {
  AdminBotAccountRegistration,
  AdminBotAuditEvent,
  AdminBotAuthSession,
  AdminBotCvChangeEvent,
  AdminBotVenueIndexStatus,
  AdminBotVenuePaper,
  AdminBotExecutionResult,
  AdminBotLabMember,
  AdminBotLogisticsRequest,
  AdminBotMemberCredential,
  AdminBotOpenReviewCycleRecord,
  AdminBotOpenReviewMilestoneRecord,
  AdminBotMeetingRecord,
  AdminBotMemberNotification,
  AdminBotMemberLocationEntry,
  AdminBotPaperRecord,
  AdminBotPasswordReset,
  AdminBotRegistrationStatus,
  AdminBotSettings,
} from "../contracts/actions.js";
import type { AdminBotStoredProposal } from "../contracts/actions.js";
import type {
  AdminBotLoginEvent,
  AdminBotLoginLocation,
  AdminBotUpdateEvent,
} from "../contracts/activity-log.js";
import type { AdminBotApiToken, AdminBotApiTokenUsage } from "../contracts/api-tokens.js";
import type {
  AdminBotBadgeAssignment,
  AdminBotBadgeDefinition,
  AdminBotBadgeNomination,
  AdminBotBadgeNominationStatus,
  AdminBotBadgeSuggestion,
  AdminBotBadgeSuggestionStatus,
} from "../contracts/badges.js";
import type { AdminBotConferenceTripRecord } from "../contracts/conference-trips.js";
import type { PublishedDeadlineRecord } from "../contracts/deadline-proposals.js";
import type {
  AdminBotEmailReviewItem,
  AdminBotEmailReviewResolution,
  AdminBotResolvedEmailReviewItem,
} from "../contracts/email-review.js";
import type { AdminBotFeedbackEntry } from "../contracts/feedback.js";
import type { DiscoveryPosition } from "../contracts/lab-sharing-discovery-cursor.js";
import type { LabSharingDiscoveryQuery } from "../contracts/lab-sharing-discovery.js";
import type { LabHelpInterest } from "../contracts/lab-sharing-interest.js";
import {
  ADMINBOT_BROADCAST_HISTORY_LIMIT,
  type LabDirectorStatus,
} from "../contracts/lab-sharing-status.js";
import type { LabHelpRequest } from "../contracts/lab-sharing.js";
import type { AdminBotLocationShareRecord } from "../contracts/lab-travel.js";
import type {
  AdminBotMeetingCheckin,
  AdminBotMeetingCheckinLink,
} from "../contracts/meeting-checkins.js";
import type {
  AdminBotMemberRequest,
  AdminBotMemberRequestStatus,
} from "../contracts/member-requests.js";
import type { OpenReviewCitationCheck } from "../contracts/openreview-citation-checks.js";
import type { AdminBotOpportunity, AdminBotOpportunityStatus } from "../contracts/opportunities.js";
import type {
  AdminBotConferenceAttendeeRecord,
  AdminBotNudgeLedgerRecord,
  AdminBotPaperReimbursementRecord,
  AdminBotSocialConsentRecord,
  AdminBotSocialDraftRecord,
  AdminBotWorkshopMatchRun,
} from "../contracts/paper-cycle.js";
import type { PaperAiTextCheck } from "../contracts/paper-integrity-checks.js";
import type { AdminBotPaperSlotRecord } from "../contracts/paper-slots.js";
import type { AdminBotPaperWeeklyUpdate } from "../contracts/paper-weekly-updates.js";
import type { AdminBotPaperflowEvidenceRecord } from "../contracts/paperflow-stages.js";
import type { AdminBotRecLetterAttestation } from "../contracts/rec-letter-attestations.js";
import type { AdminBotRecLetterFreezeIncident } from "../contracts/rec-letter-freezes.js";
import type { ReferenceScan } from "../contracts/reference-scans.js";
import type {
  AdminBotScheduledMemberChange,
  AdminBotScheduledMemberChangeStatus,
} from "../contracts/scheduled-member-changes.js";
import type { AdminBotTabVisit } from "../contracts/tab-visits.js";
import { MemberRenameBlockedError } from "../kernel/member-rename.js";
import { countNudgeLedgerWrite } from "../kernel/run-metrics.js";
import type {
  AdminBotLabMemberSummary,
  AdminBotListPage,
  AdminBotMeetingArtifactRecord,
  AdminBotMeetingCursor,
  AdminBotServiceStore,
  AdminBotSlackChannelNamingRecord,
  AdminBotSlackConnectInvite,
} from "../kernel/service.js";
import type { DiscoveredHelpRequest } from "../persistence/lab-sharing-discovery.js";
import { withApiTokenAttribution } from "../workflows/identity/api-token-context.js";
import { meetingSeriesKey, meetsDurationFloor } from "../workflows/meetings/records.js";
import { ExternalSocials } from "./external-socials.js";
import { createCollaboratorChatRequestStore } from "./collaborator-chat-requests.js";
import { discoverMemoryHelpRequests } from "./lab-sharing-discovery-memory.js";
import { createPosterPrintStore } from "./poster-printing.js";

/** Addresses are matched case-insensitively, as they are in the SQLite store. */
function slackConnectInviteKey(email: string, channelId: string): string {
  return `${email.trim().toLowerCase()}\u0000${channelId}`;
}

function memberMatchesQuery(member: AdminBotLabMember, q: string): boolean {
  const needle = q.toLowerCase();
  return [member.name, member.email, ...(member.research_topics ?? []), ...(member.projects ?? [])]
    .filter((value): value is string => Boolean(value))
    .some((value) => value.toLowerCase().includes(needle));
}

function paperMatchesQuery(paper: AdminBotPaperRecord, q: string): boolean {
  const needle = q.toLowerCase();
  return [paper.title, paper.venue, ...paper.authors]
    .filter((value): value is string => Boolean(value))
    .some((value) => value.toLowerCase().includes(needle));
}

function compareSqliteText(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left), Buffer.from(right));
}

function comparePageText(left: string, right: string): number {
  return compareSqliteText(left.toLowerCase(), right.toLowerCase());
}

/** The fields a member-id rename leaves alone: the audit log and the action ledger. */
const MEMORY_RENAME_HISTORY_FIELDS: ReadonlySet<string> = new Set([
  "auditEvents",
  "proposals",
  "executionResults",
  "executionResultsByIdempotencyKey",
  "executionClaims",
]);

/**
 * A copy of `value` with every string equal to `from` -- as a value or as an object key -- turned
 * into `to`. The in-memory reading of the SQLite rename's "the id as a whole JSON string" rule.
 * Only plain objects and arrays are walked; anything else is a leaf and kept as it is.
 */
function renameIdDeep(value: unknown, from: string, to: string): unknown {
  if (value === from) {
    return to;
  }
  if (Array.isArray(value)) {
    return value.map((entry) => renameIdDeep(entry, from, to));
  }
  if (value !== null && typeof value === "object") {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      return value;
    }
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        key === from ? to : key,
        renameIdDeep(entry, from, to),
      ]),
    );
  }
  return value;
}

/**
 * A map key with the id renamed: the whole key, a JSON-array key, or one part of a composite key
 * joined by the separators this store uses (NUL, colon, space).
 */
function renameIdInKey(key: unknown, from: string, to: string): unknown {
  if (typeof key !== "string" || key === from) {
    return key === from ? to : key;
  }
  if (key.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(key);
      if (Array.isArray(parsed)) {
        return JSON.stringify(renameIdDeep(parsed, from, to));
      }
    } catch {
      // Not JSON after all; fall through to the composite-key split.
    }
  }
  const NUL = String.fromCharCode(0);
  return key
    .split(NUL)
    .map((segment) =>
      segment
        .split(/([: ])/u)
        .map((part) => (part === from ? to : part))
        .join(""),
    )
    .join(NUL);
}

const foldAscii = (value: string) => value.replace(/[A-Z]/gu, (letter) => letter.toLowerCase());

function compareIndexedPageText(left: string, right: string): number {
  return compareSqliteText(foldAscii(left), foldAscii(right));
}

export class AdminBotMemoryStore implements AdminBotServiceStore {
  private readonly collaboratorChats = createCollaboratorChatRequestStore();
  collaboratorChatRequestStore() {
    return this.collaboratorChats;
  }
  private readonly posterPrints = createPosterPrintStore();
  posterPrintStore() {
    return this.posterPrints;
  }
  private readonly referenceScans = new Map<string, ReferenceScan>();
  getReferenceScan(submissionId: string, pdfHash: string): ReferenceScan | undefined {
    return this.referenceScans.get(JSON.stringify([submissionId, pdfHash]));
  }
  saveReferenceScan(scan: ReferenceScan): void {
    this.referenceScans.set(
      JSON.stringify([scan.submission_id, scan.pdf_sha256]),
      structuredClone(scan),
    );
  }

  private readonly openReviewCitationChecks = new Map<string, OpenReviewCitationCheck>();
  getOpenReviewCitationCheck(
    submissionId: string,
    pdfPath: string,
  ): OpenReviewCitationCheck | undefined {
    const check = this.openReviewCitationChecks.get(JSON.stringify([submissionId, pdfPath]));
    return check ? structuredClone(check) : undefined;
  }
  listOpenReviewCitationChecks(submissionId?: string): OpenReviewCitationCheck[] {
    return [...this.openReviewCitationChecks.values()]
      .filter((check) => submissionId === undefined || check.submission_id === submissionId)
      .sort((a, b) => b.checked_at.localeCompare(a.checked_at))
      .map((check) => structuredClone(check));
  }
  saveOpenReviewCitationCheck(check: OpenReviewCitationCheck): void {
    this.openReviewCitationChecks.set(
      JSON.stringify([check.submission_id, check.pdf_path]),
      structuredClone(check),
    );
  }

  private readonly paperAiTextChecks = new Map<string, PaperAiTextCheck>();
  getPaperAiTextCheck(submissionId: string, pdfPath: string): PaperAiTextCheck | undefined {
    const check = this.paperAiTextChecks.get(JSON.stringify([submissionId, pdfPath]));
    return check ? structuredClone(check) : undefined;
  }
  listPaperAiTextChecks(submissionId?: string): PaperAiTextCheck[] {
    return [...this.paperAiTextChecks.values()]
      .filter((check) => submissionId === undefined || check.submission_id === submissionId)
      .sort((a, b) => b.checked_at.localeCompare(a.checked_at))
      .map((check) => structuredClone(check));
  }
  savePaperAiTextCheck(check: PaperAiTextCheck): void {
    this.paperAiTextChecks.set(
      JSON.stringify([check.submission_id, check.pdf_path]),
      structuredClone(check),
    );
  }

  private readonly helpInterests = new Map<string, LabHelpInterest>();
  saveHelpInterest(interest: LabHelpInterest): void {
    this.helpInterests.set(
      JSON.stringify([interest.paper_id, interest.member_id]),
      structuredClone(interest),
    );
  }
  listHelpInterests(): LabHelpInterest[] {
    return [...this.helpInterests.values()].map((row) => structuredClone(row));
  }
  // Append-only, newest first, mirroring persistence/lab-sharing-status.ts. A null save retracts
  // the newest live entry rather than dropping it: the archive is the point.
  private directorBroadcasts: LabDirectorStatus[] = [];
  saveDirectorStatus(status: LabDirectorStatus | null): void {
    if (status) {
      this.directorBroadcasts.unshift(structuredClone(status));
      return;
    }
    const latest = this.directorBroadcasts[0];
    if (latest && !latest.retracted_at) {
      this.directorBroadcasts[0] = { ...latest, retracted_at: new Date().toISOString() };
    }
  }
  readDirectorStatus(): LabDirectorStatus | null {
    return structuredClone(this.directorBroadcasts[0] ?? null);
  }
  listDirectorStatusHistory(limit = ADMINBOT_BROADCAST_HISTORY_LIMIT): LabDirectorStatus[] {
    return this.directorBroadcasts.slice(0, Math.max(1, limit)).map((row) => structuredClone(row));
  }
  private readonly helpRequests = new Map<string, LabHelpRequest>();
  saveHelpRequest(request: LabHelpRequest): void {
    this.helpRequests.set(request.paper_id, structuredClone(request));
  }
  discoverHelpRequests(
    query: LabSharingDiscoveryQuery,
    after?: DiscoveryPosition,
  ): DiscoveredHelpRequest[] {
    return discoverMemoryHelpRequests(
      this.listHelpRequests(),
      (id) => this.getPaper(id),
      (id) => this.getLabMember(id),
      query,
      after,
    );
  }
  getHelpRequest(paperId: string): LabHelpRequest | undefined {
    return structuredClone(this.helpRequests.get(paperId));
  }
  listHelpRequests(): LabHelpRequest[] {
    return [...this.helpRequests.values()].map((row) => structuredClone(row));
  }
  private readonly proposals = new Map<string, AdminBotStoredProposal>();
  private readonly deadlineSubmissionActions = new Map<string, string>();
  private readonly publishedDeadlines = new Map<string, PublishedDeadlineRecord>();
  private readonly executionResults = new Map<string, AdminBotExecutionResult>();
  private readonly executionResultsByIdempotencyKey = new Map<string, AdminBotExecutionResult>();
  private readonly executionClaims = new Map<string, string>();
  private readonly labMembers = new Map<string, AdminBotLabMember>();
  private readonly badgeDefinitions = new Map<string, AdminBotBadgeDefinition>();
  private readonly badgeAssignments = new Map<string, AdminBotBadgeAssignment>();
  private readonly badgeNominations = new Map<string, AdminBotBadgeNomination>();
  private readonly badgeSuggestions = new Map<string, AdminBotBadgeSuggestion>();
  private readonly opportunities = new Map<string, AdminBotOpportunity>();
  private readonly memberRequests = new Map<string, AdminBotMemberRequest>();
  readonly externalSocials = new ExternalSocials();
  private readonly papers = new Map<string, AdminBotPaperRecord>();
  // Keyed `paperId\u0000slot`, matching the SQLite composite primary key so both stores collapse a
  // re-save onto the same row.
  private readonly paperSlots = new Map<string, AdminBotPaperSlotRecord>();
  // Keyed `paperId\u0000stage`, matching the SQLite composite primary key.
  private readonly paperflowEvidence = new Map<string, AdminBotPaperflowEvidenceRecord>();
  private readonly emailReviews = new Map<string, AdminBotEmailReviewItem>();
  private readonly resolvedEmailReviews = new Map<string, AdminBotResolvedEmailReviewItem>();
  // Keyed exactly as their SQLite primary keys are, so a re-save collapses onto the same row in
  // both stores rather than accumulating duplicates in one of them.
  private readonly nudgeLedger = new Map<string, AdminBotNudgeLedgerRecord>();
  private readonly socialDrafts = new Map<string, AdminBotSocialDraftRecord>();
  private readonly socialConsents = new Map<string, AdminBotSocialConsentRecord>();
  private readonly conferenceAttendees = new Map<string, AdminBotConferenceAttendeeRecord>();
  private readonly paperReimbursements = new Map<string, AdminBotPaperReimbursementRecord>();
  private readonly meetings = new Map<string, AdminBotMeetingRecord>();
  private readonly meetingArtifacts = new Map<string, AdminBotMeetingArtifactRecord>();
  private readonly memberNotifications = new Map<string, AdminBotMemberNotification>();
  // Keyed by member + entry, matching the SQLite primary key, so both stores dedupe identically.
  private readonly cvChanges = new Map<string, AdminBotCvChangeEvent>();
  private readonly logisticsRequests = new Map<string, AdminBotLogisticsRequest>();
  private readonly recLetterFreezeIncidents = new Map<string, AdminBotRecLetterFreezeIncident>();
  private readonly scheduledMemberChanges = new Map<string, AdminBotScheduledMemberChange>();
  private readonly recLetterAttestations = new Map<string, AdminBotRecLetterAttestation>();
  // Append-only, in insertion order. The sqlite store sorts on read; this one relies on the array
  // order being the insertion order, which is the same thing for a store that never updates a row.
  private readonly memberLocations: AdminBotMemberLocationEntry[] = [];
  // Append-only, like their SQLite tables: nothing in normal operation updates or removes an
  // event, so a plain array is the whole implementation.
  private readonly workshopMatchRuns = new Map<string, AdminBotWorkshopMatchRun>();
  private readonly loginEvents: AdminBotLoginEvent[] = [];
  private readonly tabVisits: AdminBotTabVisit[] = [];
  private readonly updateEvents: AdminBotUpdateEvent[] = [];
  private readonly openReviewCycles = new Map<string, AdminBotOpenReviewCycleRecord>();
  private readonly openReviewMilestones = new Map<string, AdminBotOpenReviewMilestoneRecord>();
  private settings: AdminBotSettings | undefined;
  private readonly auditEvents: AdminBotAuditEvent[] = [];
  private readonly credentialsByMemberId = new Map<string, AdminBotMemberCredential>();
  private readonly credentialsByEmail = new Map<string, AdminBotMemberCredential>();
  private readonly registrations = new Map<string, AdminBotAccountRegistration>();
  private readonly sessions = new Map<string, AdminBotAuthSession>();
  private readonly apiTokens = new Map<string, AdminBotApiToken>();
  private readonly passwordResets = new Map<string, AdminBotPasswordReset>();
  private readonly slackChannelNaming = new Map<string, AdminBotSlackChannelNamingRecord>();
  private readonly slackConnectInvites = new Map<string, AdminBotSlackConnectInvite>();
  // Keyed by adminBotFeedbackId, matching the SQLite primary key, so a re-rating collapses onto
  // the same row in both stores.
  private readonly feedback = new Map<string, AdminBotFeedbackEntry>();
  // Keyed `paperId\u0000memberId\u0000weekStart`, matching the SQLite composite primary key.
  private readonly paperWeeklyUpdates = new Map<string, AdminBotPaperWeeklyUpdate>();

  saveProposal(proposal: AdminBotStoredProposal): void {
    this.proposals.set(proposal.id, proposal);
  }

  getProposal(actionId: string): AdminBotStoredProposal | undefined {
    return this.proposals.get(actionId);
  }

  updateProposal(proposal: AdminBotStoredProposal): void {
    this.proposals.set(proposal.id, proposal);
  }

  listPending(limit?: number, offset = 0): AdminBotStoredProposal[] {
    const max = Number.isFinite(limit) && typeof limit === "number" ? limit : this.proposals.size;
    const pending = [...this.proposals.values()].filter((entry) => entry.status === "pending");
    return pending.slice(Math.max(0, offset), Math.max(0, offset) + max);
  }

  countPending(): number {
    return [...this.proposals.values()].filter((entry) => entry.status === "pending").length;
  }

  listProposalsByType(type: AdminBotStoredProposal["type"]): AdminBotStoredProposal[] {
    return [...this.proposals.values()].filter((proposal) => proposal.type === type);
  }

  saveDeadlineProposalSubmission(
    proposal: AdminBotStoredProposal,
    submitterMemberId: string,
    idempotencyKey: string,
  ): { proposal: AdminBotStoredProposal; created: boolean } {
    const key = `${submitterMemberId}\u0000${idempotencyKey}`;
    const existingId = this.deadlineSubmissionActions.get(key);
    const existing = existingId ? this.proposals.get(existingId) : undefined;
    if (existing) {
      return { proposal: existing, created: false };
    }
    this.proposals.set(proposal.id, proposal);
    this.deadlineSubmissionActions.set(key, proposal.id);
    return { proposal, created: true };
  }

  getDeadlineProposalSubmission(
    submitterMemberId: string,
    idempotencyKey: string,
  ): AdminBotStoredProposal | undefined {
    const id = this.deadlineSubmissionActions.get(`${submitterMemberId}\u0000${idempotencyKey}`);
    return id ? this.proposals.get(id) : undefined;
  }

  replaceDeadlineProposalRevision(
    previous: AdminBotStoredProposal,
    next: AdminBotStoredProposal,
  ): void {
    this.proposals.set(previous.id, previous);
    this.proposals.set(next.id, next);
  }

  savePublishedDeadline(record: PublishedDeadlineRecord): void {
    this.publishedDeadlines.set(record.action_id, record);
  }

  listPublishedDeadlines(): PublishedDeadlineRecord[] {
    return [...this.publishedDeadlines.values()].toSorted((left, right) =>
      left.published_at.localeCompare(right.published_at),
    );
  }

  saveExecutionResult(result: AdminBotExecutionResult): void {
    this.executionResults.set(result.action_id, result);
    if (result.idempotency_key) {
      this.executionResultsByIdempotencyKey.set(result.idempotency_key, result);
    }
  }

  getExecutionResult(actionId: string): AdminBotExecutionResult | undefined {
    return this.executionResults.get(actionId);
  }

  getExecutionResultByIdempotencyKey(idempotencyKey: string): AdminBotExecutionResult | undefined {
    return this.executionResultsByIdempotencyKey.get(idempotencyKey);
  }

  claimExecution(effectKey: string, actionId: string): boolean {
    if (this.executionClaims.has(effectKey)) {
      return false;
    }
    this.executionClaims.set(effectKey, actionId);
    return true;
  }

  releaseExecutionClaim(effectKey: string, actionId: string): void {
    if (this.executionClaims.get(effectKey) === actionId) {
      this.executionClaims.delete(effectKey);
    }
  }

  saveLabMember(member: AdminBotLabMember): void {
    this.labMembers.set(member.id, member);
  }

  patchLabMemberAuthFields(
    memberId: string,
    patch: Parameters<AdminBotServiceStore["patchLabMemberAuthFields"]>[1],
  ): boolean {
    const member = this.labMembers.get(memberId);
    if (!member) {
      return false;
    }
    this.labMembers.set(memberId, { ...member, ...patch });
    return true;
  }

  getLabMember(memberId: string): AdminBotLabMember | undefined {
    return this.labMembers.get(memberId);
  }

  listLabMembers(page?: AdminBotListPage): AdminBotLabMember[] {
    const members = [...this.labMembers.values()]
      .filter((member) => !page?.q || memberMatchesQuery(member, page.q))
      .toSorted((left, right) =>
        page
          ? compareIndexedPageText(left.name, right.name) || compareSqliteText(left.id, right.id)
          : left.name.localeCompare(right.name),
      );
    return page ? members.slice(page.offset, page.offset + page.limit) : members;
  }

  searchUnclaimedRoster(query: string, limit: number): Array<{ id: string; name: string }> {
    const needle = query.toLowerCase();
    const pending = new Set(
      [...this.registrations.values()]
        .filter((entry) => entry.kind === "claim" && entry.status === "pending")
        .map((entry) => entry.member_id),
    );
    return [...this.labMembers.values()]
      .filter(
        (member) =>
          member.name.toLowerCase().includes(needle) &&
          !this.credentialsByMemberId.has(member.id) &&
          !pending.has(member.id),
      )
      .toSorted(
        (left, right) =>
          compareIndexedPageText(left.name, right.name) || compareSqliteText(left.id, right.id),
      )
      .slice(0, limit)
      .map(({ id, name }) => ({ id, name }));
  }

  listLabMemberSummaries(): AdminBotLabMemberSummary[] {
    return [...this.labMembers.values()]
      .toSorted(
        (left, right) =>
          comparePageText(left.name, right.name) || compareSqliteText(left.id, right.id),
      )
      .map((member) => {
        const summary = { ...member };
        delete summary.field_provenance;
        delete (summary as Partial<AdminBotLabMember>).access;
        return summary.onboarding
          ? {
              ...summary,
              onboarding: {
                steps: summary.onboarding.steps.map(({ id, status }) => ({ id, status })),
              },
            }
          : summary;
      });
  }

  countLabMembers(q?: string): number {
    return [...this.labMembers.values()].filter((member) => !q || memberMatchesQuery(member, q))
      .length;
  }

  saveBadgeDefinition(badge: AdminBotBadgeDefinition): void {
    this.badgeDefinitions.set(badge.id, badge);
  }

  getBadgeDefinition(badgeId: string): AdminBotBadgeDefinition | undefined {
    return this.badgeDefinitions.get(badgeId);
  }

  listBadgeDefinitions(): AdminBotBadgeDefinition[] {
    return [...this.badgeDefinitions.values()].toSorted(
      (left, right) =>
        left.sort_order - right.sort_order ||
        left.category.localeCompare(right.category) ||
        left.name.localeCompare(right.name) ||
        (left.tier ?? "").localeCompare(right.tier ?? ""),
    );
  }

  saveBadgeAssignment(assignment: AdminBotBadgeAssignment): void {
    for (const [key, existing] of [...this.badgeAssignments]) {
      if (
        existing.member_id === assignment.member_id &&
        existing.family_key === assignment.family_key &&
        key !== badgeAssignmentKey(assignment.member_id, assignment.badge_id)
      ) {
        this.badgeAssignments.delete(key);
      }
    }
    this.badgeAssignments.set(
      badgeAssignmentKey(assignment.member_id, assignment.badge_id),
      assignment,
    );
  }

  getBadgeAssignment(memberId: string, familyKey: string): AdminBotBadgeAssignment | undefined {
    return [...this.badgeAssignments.values()].find(
      (assignment) => assignment.member_id === memberId && assignment.family_key === familyKey,
    );
  }

  listBadgeAssignments(memberId?: string | string[]): AdminBotBadgeAssignment[] {
    const selected = Array.isArray(memberId) ? new Set(memberId) : null;
    return [...this.badgeAssignments.values()]
      .filter(
        (assignment) =>
          !memberId ||
          (selected ? selected.has(assignment.member_id) : assignment.member_id === memberId),
      )
      .toSorted((left, right) => left.awarded_at.localeCompare(right.awarded_at));
  }

  deleteBadgeAssignment(memberId: string, badgeId: string): boolean {
    return this.badgeAssignments.delete(badgeAssignmentKey(memberId, badgeId));
  }

  saveBadgeNomination(nomination: AdminBotBadgeNomination): void {
    this.badgeNominations.set(nomination.id, nomination);
  }

  getBadgeNomination(nominationId: string): AdminBotBadgeNomination | undefined {
    return this.badgeNominations.get(nominationId);
  }

  listBadgeNominations(params?: {
    memberId?: string;
    status?: AdminBotBadgeNominationStatus;
  }): AdminBotBadgeNomination[] {
    return [...this.badgeNominations.values()]
      .filter(
        (nomination) =>
          (!params?.memberId || nomination.member_id === params.memberId) &&
          (!params?.status || nomination.status === params.status),
      )
      .toSorted((left, right) => right.created_at.localeCompare(left.created_at));
  }

  saveBadgeSuggestion(suggestion: AdminBotBadgeSuggestion): void {
    this.badgeSuggestions.set(suggestion.id, suggestion);
  }

  getBadgeSuggestion(suggestionId: string): AdminBotBadgeSuggestion | undefined {
    return this.badgeSuggestions.get(suggestionId);
  }

  // Both filters are honoured here rather than only in the SQLite store. `suggestedBy` is what
  // scopes a non-admin to their own suggestions, so a store that accepted the parameter and
  // ignored it would serve the whole queue to every member -- and since the tests run on this
  // store, nothing would catch it.
  listBadgeSuggestions(params?: {
    suggestedBy?: string;
    status?: AdminBotBadgeSuggestionStatus;
  }): AdminBotBadgeSuggestion[] {
    return [...this.badgeSuggestions.values()]
      .filter(
        (suggestion) =>
          (!params?.suggestedBy || suggestion.suggested_by === params.suggestedBy) &&
          (!params?.status || suggestion.status === params.status),
      )
      .toSorted((left, right) => right.created_at.localeCompare(left.created_at));
  }

  saveOpportunity(opportunity: AdminBotOpportunity): void {
    this.opportunities.set(opportunity.id, opportunity);
  }

  getOpportunity(opportunityId: string): AdminBotOpportunity | undefined {
    return this.opportunities.get(opportunityId);
  }

  listOpportunities(params?: {
    memberId?: string;
    status?: AdminBotOpportunityStatus;
  }): AdminBotOpportunity[] {
    return [...this.opportunities.values()]
      .filter(
        (opportunity) =>
          (!params?.memberId || opportunity.submitted_by_member_id === params.memberId) &&
          (!params?.status || opportunity.status === params.status),
      )
      .toSorted((left, right) => right.created_at.localeCompare(left.created_at));
  }

  deleteOpportunity(opportunityId: string): boolean {
    return this.opportunities.delete(opportunityId);
  }

  saveMemberRequest(request: AdminBotMemberRequest): void {
    this.memberRequests.set(request.id, request);
  }

  getMemberRequest(requestId: string): AdminBotMemberRequest | undefined {
    return this.memberRequests.get(requestId);
  }

  listMemberRequests(params?: {
    requestedBy?: string;
    status?: AdminBotMemberRequestStatus;
  }): AdminBotMemberRequest[] {
    return [...this.memberRequests.values()]
      .filter(
        (request) =>
          (!params?.requestedBy || request.requested_by === params.requestedBy) &&
          (!params?.status || request.status === params.status),
      )
      .toSorted((left, right) => right.created_at.localeCompare(left.created_at));
  }

  deleteMemberRequest(requestId: string): boolean {
    return this.memberRequests.delete(requestId);
  }

  private readonly retiredMembers = new Map<string, string>();
  retiredMemberTarget(memberId: string): string | undefined {
    return this.retiredMembers.get(memberId);
  }
  retireLabMember(memberId: string, survivorId: string, _at: string): void {
    this.retiredMembers.set(memberId, survivorId);
    this.labMembers.delete(memberId);
  }

  deleteLabMember(memberId: string): boolean {
    return this.labMembers.delete(memberId);
  }

  /**
   * The in-memory mirror of the SQLite purge.
   *
   * Same list as the store's `MEMBER_OWNED_COLUMNS`: everything a merge would repoint, plus the
   * rows a merge deliberately keeps because a survivor inherits them and a delete has nobody to.
   * Sessions stay out here too -- the service revokes them before calling this.
   */
  purgeMemberReferences(memberId: string): Record<string, number> {
    const removed: Record<string, number> = {};
    const drop = (label: string, count: number) => {
      if (count > 0) {
        removed[label] = (removed[label] ?? 0) + count;
      }
    };
    const purgeMap = <T extends { member_id?: string }>(map: Map<string, T>, label: string) => {
      let count = 0;
      for (const [key, record] of [...map]) {
        if (record.member_id === memberId) {
          map.delete(key);
          count += 1;
        }
      }
      drop(label, count);
    };
    const purgeList = <T>(list: T[], label: string, owned: (entry: T) => boolean) => {
      let count = 0;
      for (let index = list.length - 1; index >= 0; index -= 1) {
        const entry = list[index];
        if (entry !== undefined && owned(entry)) {
          list.splice(index, 1);
          count += 1;
        }
      }
      drop(label, count);
    };

    purgeMap(this.cvChanges, "cv_changes");
    purgeMap(this.logisticsRequests, "logistics_requests");
    purgeMap(this.nudgeLedger, "nudge_ledger");
    purgeMap(this.socialConsents, "social_draft_consents");
    purgeMap(this.conferenceAttendees, "conference_attendees");
    purgeMap(this.paperReimbursements, "paper_reimbursements");
    purgeMap(this.badgeAssignments, "badge_assignments");
    purgeMap(this.badgeNominations, "badge_nominations");
    {
      let dropped = 0;
      for (const [key, opportunity] of [...this.opportunities]) {
        if (opportunity.submitted_by_member_id !== memberId) {
          continue;
        }
        // An approved entry is on the board for the whole lab and is not this member's to take
        // with them; it keeps its row and loses only the name attached to it. Anything never
        // published goes with them.
        if (opportunity.status === "approved") {
          const { submitted_by_member_id: _purged, ...rest } = opportunity;
          this.opportunities.set(key, rest);
          continue;
        }
        this.opportunities.delete(key);
        dropped += 1;
      }
      drop("opportunities", dropped);
    }
    purgeMap(this.registrations, "account_registrations");
    purgeMap(this.passwordResets, "password_resets");
    // The rows a merge keeps and a delete cannot.
    purgeMap(this.memberNotifications, "member_notifications");
    purgeMap(this.feedback, "feedback");
    purgeMap(this.paperWeeklyUpdates, "paper_weekly_updates");

    for (const [credentialMemberId, credential] of [...this.credentialsByMemberId]) {
      if (credentialMemberId !== memberId) {
        continue;
      }
      this.credentialsByMemberId.delete(credentialMemberId);
      this.credentialsByEmail.delete(credential.email);
      drop("member_credentials", 1);
    }
    purgeList(this.memberLocations, "member_locations", (entry) => entry.member_id === memberId);
    purgeList(this.loginEvents, "login_events", (entry) => entry.member_id === memberId);
    purgeList(this.tabVisits, "tab_visits", (entry) => entry.member_id === memberId);
    // Either column makes the row this member's, unlike the merge, which repoints them
    // independently: there is no survivor to attribute the other half to.
    purgeList(
      this.updateEvents,
      "update_events",
      (entry) => entry.member_id === memberId || entry.subject_member_id === memberId,
    );
    for (const [key, draft] of [...this.socialDrafts]) {
      if (draft.generated_by_member_id === memberId) {
        this.socialDrafts.set(key, {
          ...draft,
          generated_by_member_id: undefined,
        });
        drop("social_drafts.generated_by", 1);
      }
    }
    for (const [key, slot] of [...this.paperSlots]) {
      let updated = slot;
      if (slot.provided_by_member_id === memberId) {
        updated = { ...updated, provided_by_member_id: undefined };
        drop("paper_slots.provided_by", 1);
      }
      if (slot.waived_by_member_id === memberId) {
        updated = { ...updated, waived_by_member_id: undefined };
        drop("paper_slots.waived_by", 1);
      }
      if (updated !== slot) {
        this.paperSlots.set(key, updated);
      }
    }
    for (const [key, submitter] of [...this.deadlineSubmissionActions]) {
      if (submitter === memberId) {
        this.deadlineSubmissionActions.delete(key);
        drop("deadline_submission_keys", 1);
      }
    }
    return removed;
  }

  /**
   * The in-memory mirror of the SQLite rename, and generic for the same reason: it walks every
   * collection this store holds rather than a list that would fall behind the next one added. The
   * audit log and the action ledger are left alone as history (MEMBER_RENAME_HISTORY_TABLES says
   * why), and an action still open on the member refuses the rename. Two passes -- plan
   * everything, then write -- so a collision throws with nothing changed, as the SQLite
   * transaction rolls back.
   */
  renameMemberId(fromMemberId: string, toMemberId: string): Record<string, number> {
    const fromJson = JSON.stringify(fromMemberId);
    const open = [...this.proposals.values()]
      .filter(
        (proposal) =>
          (proposal.status === "pending" || proposal.status === "approved") &&
          JSON.stringify(proposal).includes(fromJson),
      )
      .map((proposal) => proposal.id);
    if (open.length > 0) {
      throw new MemberRenameBlockedError(open.slice(0, 5));
    }
    const changed: Record<string, number> = {};
    const fields = this as unknown as Record<string, unknown>;
    const writes: Array<() => void> = [];
    for (const field of Object.keys(fields)) {
      const current = fields[field];
      if (MEMORY_RENAME_HISTORY_FIELDS.has(field) || typeof current === "function") {
        continue;
      }
      if (current instanceof Map) {
        const next = new Map<unknown, unknown>();
        let count = 0;
        for (const [key, entry] of current) {
          const nextKey = renameIdInKey(key, fromMemberId, toMemberId);
          const nextEntry = renameIdDeep(entry, fromMemberId, toMemberId);
          if (next.has(nextKey)) {
            throw new Error(`${field} already holds a record keyed on "${String(nextKey)}"`);
          }
          next.set(nextKey, nextEntry);
          if (nextKey !== key || JSON.stringify(nextEntry) !== JSON.stringify(entry)) {
            count += 1;
          }
        }
        if (count > 0) {
          changed[field] = count;
          writes.push(() => {
            current.clear();
            for (const [key, entry] of next) {
              current.set(key, entry);
            }
          });
        }
      } else if (current instanceof Set) {
        const next = [...current].map((entry) => renameIdDeep(entry, fromMemberId, toMemberId));
        const count = next.filter((entry, index) => entry !== [...current][index]).length;
        if (count > 0) {
          changed[field] = count;
          writes.push(() => {
            current.clear();
            for (const entry of next) {
              current.add(entry);
            }
          });
        }
      } else if (Array.isArray(current)) {
        const next = current.map((entry) => renameIdDeep(entry, fromMemberId, toMemberId));
        const count = next.filter(
          (entry, index) => JSON.stringify(entry) !== JSON.stringify(current[index]),
        ).length;
        if (count > 0) {
          changed[field] = count;
          writes.push(() => current.splice(0, current.length, ...next));
        }
      } else if (current !== null && typeof current === "object") {
        const next = renameIdDeep(current, fromMemberId, toMemberId);
        if (JSON.stringify(next) !== JSON.stringify(current)) {
          changed[field] = 1;
          writes.push(() => {
            fields[field] = next;
          });
        }
      }
    }
    for (const write of writes) {
      write();
    }
    return changed;
  }

  /**
   * The in-memory mirror of the SQLite sweep.
   *
   * Every map here is keyed by something that includes the subject rather than the member, so a
   * repoint is a rewrite of the value and, where the key itself names the member, a re-key. The
   * collision rule matches SQLite's `UPDATE OR IGNORE` + delete: if the survivor already has a row
   * for the same subject, theirs stands and the duplicate's is dropped.
   */
  reassignMemberReferences(fromMemberId: string, toMemberId: string): Record<string, number> {
    const moved: Record<string, number> = {};
    const bump = (label: string) => {
      moved[label] = (moved[label] ?? 0) + 1;
    };
    const remap = <T extends { member_id?: string }>(
      map: Map<string, T>,
      label: string,
      rekey: (key: string, record: T) => string,
    ) => {
      for (const [key, record] of [...map]) {
        if (record.member_id !== fromMemberId) {
          continue;
        }
        map.delete(key);
        const updated = { ...record, member_id: toMemberId } as T;
        const nextKey = rekey(key, updated);
        if (!map.has(nextKey)) {
          map.set(nextKey, updated);
          bump(label);
        }
      }
    };
    remap(this.cvChanges, "cv_changes", (key) => key.replace(fromMemberId, toMemberId));
    remap(this.logisticsRequests, "logistics_requests", (key) => key);
    remap(this.nudgeLedger, "nudge_ledger", (key) => key.replace(fromMemberId, toMemberId));
    remap(this.socialConsents, "social_draft_consents", (key) =>
      key.replace(fromMemberId, toMemberId),
    );
    remap(this.conferenceAttendees, "conference_attendees", (key) =>
      key.replace(fromMemberId, toMemberId),
    );
    remap(this.paperReimbursements, "paper_reimbursements", (key) =>
      key.replace(fromMemberId, toMemberId),
    );
    remap(this.badgeAssignments, "badge_assignments", (_key, record) =>
      badgeAssignmentKey(record.member_id, record.badge_id),
    );
    remap(this.badgeNominations, "badge_nominations", (key) => key);
    for (const [key, opportunity] of [...this.opportunities]) {
      if (opportunity.submitted_by_member_id !== fromMemberId) {
        continue;
      }
      this.opportunities.set(key, { ...opportunity, submitted_by_member_id: toMemberId });
      bump("opportunities");
    }
    remap(this.registrations, "account_registrations", (key) => key);
    remap(this.passwordResets, "password_resets", (key) => key);
    // Sessions are not repointed -- see the note in the SQLite store; the service revokes the
    // retired member's instead. Credentials are, and the survivor's own wins a collision.
    for (const [memberId, credential] of [...this.credentialsByMemberId]) {
      if (memberId !== fromMemberId) {
        continue;
      }
      this.credentialsByMemberId.delete(memberId);
      if (this.credentialsByMemberId.has(toMemberId)) {
        this.credentialsByEmail.delete(credential.email);
        continue;
      }
      const moved_credential = { ...credential, member_id: toMemberId };
      this.credentialsByMemberId.set(toMemberId, moved_credential);
      this.credentialsByEmail.set(credential.email, moved_credential);
      bump("member_credentials");
    }
    for (const [index, entry] of this.memberLocations.entries()) {
      if (entry.member_id === fromMemberId) {
        this.memberLocations[index] = { ...entry, member_id: toMemberId };
        bump("member_locations");
      }
    }
    for (const [index, entry] of this.loginEvents.entries()) {
      if (entry.member_id === fromMemberId) {
        this.loginEvents[index] = { ...entry, member_id: toMemberId };
        bump("login_events");
      }
    }
    for (const [index, entry] of this.tabVisits.entries()) {
      if (entry.member_id === fromMemberId) {
        this.tabVisits[index] = { ...entry, member_id: toMemberId };
        bump("tab_visits");
      }
    }
    // Both columns, for the reason the SQLite sweep spells out: moving who typed without moving
    // whose record was touched would flip a self-edit into an admin edit.
    for (const [index, entry] of this.updateEvents.entries()) {
      const moved = {
        ...entry,
        ...(entry.member_id === fromMemberId ? { member_id: toMemberId } : {}),
        ...(entry.subject_member_id === fromMemberId ? { subject_member_id: toMemberId } : {}),
      };
      if (
        moved.member_id !== entry.member_id ||
        moved.subject_member_id !== entry.subject_member_id
      ) {
        this.updateEvents[index] = moved;
        bump("update_events");
      }
    }
    for (const [key, draft] of [...this.socialDrafts]) {
      if (draft.generated_by_member_id === fromMemberId) {
        this.socialDrafts.set(key, {
          ...draft,
          generated_by_member_id: toMemberId,
        });
        bump("social_drafts");
      }
    }
    for (const [key, slot] of [...this.paperSlots]) {
      let updated = slot;
      if (slot.provided_by_member_id === fromMemberId) {
        updated = { ...updated, provided_by_member_id: toMemberId };
        bump("paper_slots.provided_by");
      }
      if (slot.waived_by_member_id === fromMemberId) {
        updated = { ...updated, waived_by_member_id: toMemberId };
        bump("paper_slots.waived_by");
      }
      if (updated !== slot) {
        this.paperSlots.set(key, updated);
      }
    }
    return moved;
  }

  savePaper(paper: AdminBotPaperRecord): void {
    this.papers.set(paper.id, paper);
  }

  getPaper(paperId: string): AdminBotPaperRecord | undefined {
    return this.papers.get(paperId);
  }

  listPapers(page?: AdminBotListPage & { authorMemberId?: string }): AdminBotPaperRecord[] {
    const papers = [...this.papers.values()]
      .filter(
        (paper) =>
          !page?.authorMemberId ||
          paper.author_links?.some((author) => author.member_id === page.authorMemberId),
      )
      .filter((paper) => !page?.q || paperMatchesQuery(paper, page.q))
      .toSorted((left, right) =>
        page
          ? compareIndexedPageText(left.title, right.title) || compareSqliteText(left.id, right.id)
          : left.title.localeCompare(right.title),
      );
    return page ? papers.slice(page.offset, page.offset + page.limit) : papers;
  }

  countPapers(filter?: { q?: string; authorMemberId?: string }): number {
    return this.listPapers(filter && { ...filter, limit: Number.MAX_SAFE_INTEGER, offset: 0 })
      .length;
  }

  deletePaper(paperId: string): boolean {
    for (const draft of this.listSocialDrafts(paperId)) {
      for (const [key, consent] of [...this.socialConsents.entries()]) {
        if (consent.draft_id === draft.id) {
          this.socialConsents.delete(key);
        }
      }
    }
    for (const map of [
      this.paperSlots,
      this.socialDrafts,
      this.conferenceAttendees,
      this.paperReimbursements,
      this.paperflowEvidence,
      this.paperWeeklyUpdates,
    ] as Array<Map<string, { paper_id: string }>>) {
      for (const [key, record] of [...map.entries()]) {
        if (record.paper_id === paperId) {
          map.delete(key);
        }
      }
    }
    for (const [key, entry] of [...this.nudgeLedger.entries()]) {
      if (
        (entry.domain === "paper_slot" || entry.domain === "paperflow_stage") &&
        entry.subject_id.startsWith(`${paperId}:`)
      ) {
        this.nudgeLedger.delete(key);
      }
    }
    return this.papers.delete(paperId);
  }

  saveNudgeLedgerEntry(record: AdminBotNudgeLedgerRecord): void {
    const key = `${record.domain}|${record.subject_id}|${record.member_id}`;
    countNudgeLedgerWrite(this.nudgeLedger.get(key)?.nudge_count, record);
    this.nudgeLedger.set(key, record);
  }

  listNudgeLedger(domain?: string): AdminBotNudgeLedgerRecord[] {
    return [...this.nudgeLedger.values()].filter(
      (entry) => domain === undefined || entry.domain === domain,
    );
  }

  saveSocialDraft(record: AdminBotSocialDraftRecord): void {
    this.socialDrafts.set(record.id, record);
  }

  listSocialDrafts(paperId?: string, draftId?: string): AdminBotSocialDraftRecord[] {
    return [...this.socialDrafts.values()]
      .filter(
        (draft) =>
          (paperId === undefined || draft.paper_id === paperId) &&
          (draftId === undefined || draft.id === draftId),
      )
      .toSorted((left, right) => right.generated_at.localeCompare(left.generated_at));
  }

  saveSocialConsent(record: AdminBotSocialConsentRecord): void {
    this.socialConsents.set(`${record.draft_id}|${record.member_id}`, record);
  }

  listSocialConsents(draftId?: string): AdminBotSocialConsentRecord[] {
    return [...this.socialConsents.values()].filter(
      (consent) => draftId === undefined || consent.draft_id === draftId,
    );
  }

  private readonly conferenceTrips = new Map<string, AdminBotConferenceTripRecord>();

  saveConferenceTrip(record: AdminBotConferenceTripRecord): void {
    this.conferenceTrips.set(
      JSON.stringify([record.conference_key, record.member_id]),
      structuredClone(record),
    );
  }

  deleteConferenceTrip(conferenceKey: string, memberId: string): boolean {
    return this.conferenceTrips.delete(JSON.stringify([conferenceKey, memberId]));
  }

  listConferenceTrips(conferenceKey?: string): AdminBotConferenceTripRecord[] {
    return [...this.conferenceTrips.values()]
      .filter((trip) => !conferenceKey || trip.conference_key === conferenceKey)
      .map((trip) => structuredClone(trip))
      .toSorted(
        (left, right) =>
          left.conference_key.localeCompare(right.conference_key) ||
          left.member_id.localeCompare(right.member_id),
      );
  }

  // The Travel tab's location opt-in, mirroring persistence/location-shares.ts: one row per member
  // who switched it on, deleted outright when they switch it off.
  private readonly locationShares = new Map<string, AdminBotLocationShareRecord>();

  saveLocationShare(record: AdminBotLocationShareRecord): void {
    this.locationShares.set(record.member_id, structuredClone(record));
  }

  getLocationShare(memberId: string): AdminBotLocationShareRecord | undefined {
    const row = this.locationShares.get(memberId);
    return row ? structuredClone(row) : undefined;
  }

  listLocationShares(): AdminBotLocationShareRecord[] {
    return [...this.locationShares.values()]
      .map((row) => structuredClone(row))
      .toSorted((left, right) => left.member_id.localeCompare(right.member_id));
  }

  deleteLocationShare(memberId: string): boolean {
    return this.locationShares.delete(memberId);
  }

  // Meeting check-ins, mirroring persistence/meeting-checkins.ts. Check-ins are keyed by
  // link|day|person, which is the SQLite table's unique constraint.
  private readonly meetingCheckinLinks = new Map<string, AdminBotMeetingCheckinLink>();
  private readonly meetingCheckins = new Map<
    string,
    { checkin: AdminBotMeetingCheckin; personKey: string }
  >();

  saveMeetingCheckinLink(link: AdminBotMeetingCheckinLink): void {
    this.meetingCheckinLinks.set(link.id, structuredClone(link));
  }

  getMeetingCheckinLink(id: string): AdminBotMeetingCheckinLink | undefined {
    const link = this.meetingCheckinLinks.get(id);
    return link ? structuredClone(link) : undefined;
  }

  getMeetingCheckinLinkBySeries(seriesKey: string): AdminBotMeetingCheckinLink | undefined {
    const link = [...this.meetingCheckinLinks.values()].find((row) => row.series_key === seriesKey);
    return link ? structuredClone(link) : undefined;
  }

  insertMeetingCheckin(checkin: AdminBotMeetingCheckin, personKey: string): boolean {
    const key = `${checkin.link_id}|${checkin.occurrence_date}|${personKey}`;
    if (this.meetingCheckins.has(key)) {
      return false;
    }
    this.meetingCheckins.set(key, { checkin: structuredClone(checkin), personKey });
    return true;
  }

  listMeetingCheckins(linkId: string, occurrenceDate: string): AdminBotMeetingCheckin[] {
    return [...this.meetingCheckins.values()]
      .map((row) => row.checkin)
      .filter((row) => row.link_id === linkId && row.occurrence_date === occurrenceDate)
      .toSorted(
        (left, right) =>
          left.checked_in_at.localeCompare(right.checked_in_at) || left.id.localeCompare(right.id),
      )
      .map((row) => structuredClone(row));
  }

  listMeetingCheckinLinks(): AdminBotMeetingCheckinLink[] {
    return [...this.meetingCheckinLinks.values()]
      .toSorted(
        (left, right) => left.topic.localeCompare(right.topic) || left.id.localeCompare(right.id),
      )
      .map((link) => structuredClone(link));
  }

  listMeetingCheckinsSince(linkId: string, fromDate: string): AdminBotMeetingCheckin[] {
    return [...this.meetingCheckins.values()]
      .map((row) => row.checkin)
      .filter((row) => row.link_id === linkId && row.occurrence_date >= fromDate)
      .toSorted(
        (left, right) =>
          left.occurrence_date.localeCompare(right.occurrence_date) ||
          left.checked_in_at.localeCompare(right.checked_in_at) ||
          left.id.localeCompare(right.id),
      )
      .map((row) => structuredClone(row));
  }

  getMeetingCheckin(id: string): AdminBotMeetingCheckin | undefined {
    const row = [...this.meetingCheckins.values()].find((entry) => entry.checkin.id === id);
    return row ? structuredClone(row.checkin) : undefined;
  }

  deleteMeetingCheckin(id: string): boolean {
    const entry = [...this.meetingCheckins.entries()].find(([, row]) => row.checkin.id === id);
    return entry ? this.meetingCheckins.delete(entry[0]) : false;
  }

  mapMeetingCheckin(id: string, memberId: string): boolean {
    const entry = [...this.meetingCheckins.entries()].find(([, row]) => row.checkin.id === id);
    if (!entry) {
      return false;
    }
    const [oldKey, row] = entry;
    this.meetingCheckins.delete(oldKey);
    const key = `${row.checkin.link_id}|${row.checkin.occurrence_date}|${memberId}`;
    if (!this.meetingCheckins.has(key)) {
      this.meetingCheckins.set(key, {
        checkin: { ...row.checkin, member_id: memberId },
        personKey: memberId,
      });
    }
    return true;
  }

  saveConferenceAttendee(record: AdminBotConferenceAttendeeRecord): void {
    this.conferenceAttendees.set(`${record.paper_id}|${record.attendee_key}`, record);
  }

  listConferenceAttendees(paperId?: string): AdminBotConferenceAttendeeRecord[] {
    return [...this.conferenceAttendees.values()]
      .filter((entry) => paperId === undefined || entry.paper_id === paperId)
      .toSorted((left, right) => left.name.localeCompare(right.name));
  }

  savePaperReimbursement(record: AdminBotPaperReimbursementRecord): void {
    this.paperReimbursements.set(`${record.paper_id}|${record.member_id}`, record);
  }

  listPaperReimbursements(paperId?: string): AdminBotPaperReimbursementRecord[] {
    return [...this.paperReimbursements.values()].filter(
      (entry) => paperId === undefined || entry.paper_id === paperId,
    );
  }

  savePaperSlot(record: AdminBotPaperSlotRecord): void {
    this.paperSlots.set(`${record.paper_id}\u0000${record.slot}`, record);
  }

  listPaperSlots(paperId?: string): AdminBotPaperSlotRecord[] {
    return [...this.paperSlots.values()]
      .filter((record) => paperId === undefined || record.paper_id === paperId)
      .toSorted(
        (left, right) =>
          left.paper_id.localeCompare(right.paper_id) || left.slot.localeCompare(right.slot),
      );
  }

  savePaperflowEvidence(record: AdminBotPaperflowEvidenceRecord): void {
    // First sighting wins, matching the sqlite store's ON CONFLICT DO NOTHING: a stage that
    // already closed keeps the mail that closed it.
    const key = `${record.paper_id}\u0000${record.stage}`;
    if (this.paperflowEvidence.has(key)) {
      return;
    }
    this.paperflowEvidence.set(key, record);
  }

  deletePaperflowEvidence(paperId: string, stage: string): boolean {
    return this.paperflowEvidence.delete(`${paperId}\u0000${stage}`);
  }

  listPaperflowEvidence(paperId?: string): AdminBotPaperflowEvidenceRecord[] {
    return [...this.paperflowEvidence.values()]
      .filter((record) => paperId === undefined || record.paper_id === paperId)
      .toSorted(
        (left, right) =>
          left.paper_id.localeCompare(right.paper_id) || left.stage.localeCompare(right.stage),
      );
  }

  /** Test and no-database servers may seed the same queue the hourly script writes in SQLite. */
  saveEmailReview(review: AdminBotEmailReviewItem): void {
    this.emailReviews.set(review.message_id, structuredClone(review));
    this.resolvedEmailReviews.delete(review.message_id);
  }

  listEmailReviews(): AdminBotEmailReviewItem[] {
    return [...this.emailReviews.values()]
      .map((review) => structuredClone(review))
      .sort((left, right) => right.updated_at.localeCompare(left.updated_at));
  }

  getEmailReview(messageId: string): AdminBotEmailReviewItem | undefined {
    const review = this.emailReviews.get(messageId);
    return review ? structuredClone(review) : undefined;
  }

  listResolvedEmailReviews(limit: number): AdminBotResolvedEmailReviewItem[] {
    return [...this.resolvedEmailReviews.values()]
      .toSorted((left, right) => right.resolved_at.localeCompare(left.resolved_at))
      .slice(0, limit)
      .map((review) => structuredClone(review));
  }

  resolveEmailReview(params: {
    messageId: string;
    resolution: AdminBotEmailReviewResolution["kind"];
    resolvedBy: string;
    resolvedAt: string;
  }): boolean {
    const review = this.emailReviews.get(params.messageId);
    if (!review) {
      return false;
    }
    this.emailReviews.delete(params.messageId);
    this.resolvedEmailReviews.set(params.messageId, {
      ...structuredClone(review),
      resolution: params.resolution,
      resolved_by: params.resolvedBy,
      resolved_at: params.resolvedAt,
    });
    return true;
  }

  appendMemberLocation(entry: AdminBotMemberLocationEntry): void {
    this.memberLocations.push(entry);
  }

  listMemberLocations(memberId: string, limit?: number): AdminBotMemberLocationEntry[] {
    const entries = this.memberLocations
      .filter((entry) => entry.member_id === memberId)
      .toSorted((left, right) => right.observed_at.localeCompare(left.observed_at));
    return typeof limit === "number" ? entries.slice(0, limit) : entries;
  }

  listMemberLocationsSince(since: string): AdminBotMemberLocationEntry[] {
    return this.memberLocations.filter((entry) => entry.observed_at >= since);
  }

  saveWorkshopMatchRun(run: AdminBotWorkshopMatchRun): void {
    // Stamped here as well as in SQLite, so a caller that reads `progress_at` to tell a live pass
    // from an abandoned one behaves the same against either store.
    this.workshopMatchRuns.set(run.id, {
      ...run,
      calls_failed: run.calls_failed ?? 0,
      progress_at: new Date().toISOString(),
    });
  }

  latestWorkshopMatchRun(): AdminBotWorkshopMatchRun | undefined {
    // Insertion order breaks a tie on `started_at`, which is a millisecond stamp two runs really
    // can share: replacing a wedged pass writes the old row off and starts the new one in the same
    // tick. A stable sort on the timestamp alone hands back whichever was inserted first -- the
    // dead one -- so the replacement is invisible and the tab stays wedged on the run it replaced.
    return [...this.workshopMatchRuns.values()]
      .map((run, index) => ({ run, index }))
      .toSorted(
        (left, right) =>
          right.run.started_at.localeCompare(left.run.started_at) || right.index - left.index,
      )[0]?.run;
  }

  appendLoginEvent(event: AdminBotLoginEvent): void {
    this.loginEvents.push(event);
  }

  /**
   * The one in-place write either log has. See the SQLite side for why enriching a row is not the
   * same as editing the fact it records.
   *
   * Each field falls back to what is already there, matching the COALESCE over there: a later
   * country-only answer must not blank a city an earlier one resolved.
   */
  attachLoginEventLocation(id: string, location: AdminBotLoginLocation): void {
    const index = this.loginEvents.findIndex((event) => event.id === id);
    const existing = this.loginEvents[index];
    if (!existing) {
      return;
    }
    const merged = { ...existing };
    for (const field of ["country", "continent", "city", "timezone"] as const) {
      const value = location[field];
      if (value) {
        merged[field] = value;
      }
    }
    this.loginEvents[index] = merged;
  }

  listLoginEvents(memberId: string, limit?: number): AdminBotLoginEvent[] {
    return recentFirst(
      this.loginEvents.filter((event) => event.member_id === memberId),
      limit,
    );
  }

  listLoginEventsSince(since: string): AdminBotLoginEvent[] {
    return recentFirst(this.loginEvents.filter((event) => event.at >= since));
  }

  appendTabVisit(visit: AdminBotTabVisit): void {
    this.tabVisits.push(visit);
  }

  listTabVisitsSince(since: string): AdminBotTabVisit[] {
    return recentFirst(this.tabVisits.filter((visit) => visit.at >= since));
  }

  appendUpdateEvent(event: AdminBotUpdateEvent): void {
    this.updateEvents.push(event);
  }

  listUpdateEventsByMember(memberId: string, limit?: number): AdminBotUpdateEvent[] {
    return recentFirst(
      this.updateEvents.filter((event) => event.member_id === memberId),
      limit,
    );
  }

  listUpdateEventsBySlot(slotId: string, limit?: number): AdminBotUpdateEvent[] {
    return recentFirst(
      this.updateEvents.filter((event) => event.slot_id === slotId),
      limit,
    );
  }

  listUpdateEventsSince(since: string): AdminBotUpdateEvent[] {
    return recentFirst(this.updateEvents.filter((event) => event.at >= since));
  }

  listRecentUpdateEvents(limit: number): AdminBotUpdateEvent[] {
    return recentFirst(this.updateEvents, limit);
  }

  listUpdateEventsForMemberRecord(memberId: string, limit: number): AdminBotUpdateEvent[] {
    return recentFirst(
      this.updateEvents.filter(
        (event) =>
          event.subject_member_id === memberId ||
          (!event.subject_member_id && event.member_id === memberId && event.subject === "profile"),
      ),
      limit,
    );
  }

  listUpdateEventsForPaper(paperId: string, limit: number): AdminBotUpdateEvent[] {
    return recentFirst(
      this.updateEvents.filter(
        (event) =>
          event.slot_id === `paper:${paperId}` ||
          event.slot_id.startsWith(`paper_slot:${paperId}:`),
      ),
      limit,
    );
  }

  saveMeeting(meeting: AdminBotMeetingRecord): void {
    this.meetings.set(meeting.id, meeting);
  }

  getMeeting(meetingId: string): AdminBotMeetingRecord | undefined {
    return this.meetings.get(meetingId);
  }

  listMeetings(): AdminBotMeetingRecord[] {
    return [...this.meetings.values()];
  }

  listMeetingHeads(): AdminBotMeetingRecord[] {
    return [...this.meetings.values()];
  }

  listMeetingsPage(options: {
    limit: number;
    before?: AdminBotMeetingCursor;
    minimumMinutes: number;
    seriesKey?: string;
  }): AdminBotMeetingRecord[] {
    const timestamp = (meeting: AdminBotMeetingCursor) => Date.parse(meeting.started_at) || 0;
    return [...this.meetings.values()]
      .filter((meeting) => meetsDurationFloor(meeting, options.minimumMinutes))
      .filter(
        (meeting) =>
          options.seriesKey === undefined || meetingSeriesKey(meeting.topic) === options.seriesKey,
      )
      .filter(
        (meeting) =>
          !options.before ||
          timestamp(meeting) < timestamp(options.before) ||
          (timestamp(meeting) === timestamp(options.before) &&
            compareSqliteText(meeting.id, options.before.id) < 0),
      )
      .sort(
        (left, right) => timestamp(right) - timestamp(left) || compareSqliteText(right.id, left.id),
      )
      .slice(0, options.limit);
  }

  deleteMeeting(meetingId: string): boolean {
    return this.meetings.delete(meetingId);
  }

  hasAttachedMeetingArtifact(fileId: string): boolean {
    return this.meetingArtifacts.get(fileId)?.status === "attached";
  }

  recordMeetingArtifact(record: AdminBotMeetingArtifactRecord): void {
    this.meetingArtifacts.set(record.file_id, structuredClone(record));
  }

  saveMemberNotification(notification: AdminBotMemberNotification): void {
    this.memberNotifications.set(notification.id, notification);
  }

  listMemberNotifications(memberId: string): AdminBotMemberNotification[] {
    return [...this.memberNotifications.values()]
      .filter((notification) => notification.member_id === memberId)
      .toSorted((left, right) => right.created_at.localeCompare(left.created_at));
  }

  listEscalatedMemberNotifications(): AdminBotMemberNotification[] {
    return [...this.memberNotifications.values()]
      .filter((notification) => notification.escalated_at && !notification.read_at)
      .toSorted((left, right) => (left.escalated_at ?? "").localeCompare(right.escalated_at ?? ""));
  }

  deleteMemberNotification(notificationId: string): boolean {
    return this.memberNotifications.delete(notificationId);
  }

  saveOpenReviewCycle(cycle: AdminBotOpenReviewCycleRecord): void {
    this.openReviewCycles.set(`${cycle.venue_id} ${cycle.role}`, cycle);
  }

  listOpenReviewCycles(): AdminBotOpenReviewCycleRecord[] {
    return [...this.openReviewCycles.values()].toSorted(
      (left, right) => left.deadline_ms - right.deadline_ms,
    );
  }

  recordOpenReviewMilestone(milestone: AdminBotOpenReviewMilestoneRecord): boolean {
    const key = `${milestone.venue_id} ${milestone.role} ${milestone.milestone_key}`;
    if (this.openReviewMilestones.has(key)) {
      return false;
    }
    this.openReviewMilestones.set(key, milestone);
    return true;
  }

  listOpenReviewMilestones(venueId?: string): AdminBotOpenReviewMilestoneRecord[] {
    return [...this.openReviewMilestones.values()]
      .filter((milestone) => !venueId || milestone.venue_id === venueId)
      .toSorted((left, right) => left.fired_at.localeCompare(right.fired_at));
  }

  recordCvChanges(events: AdminBotCvChangeEvent[]): AdminBotCvChangeEvent[] {
    const inserted: AdminBotCvChangeEvent[] = [];
    for (const event of events) {
      const key = `${event.member_id} ${cvEntryKey(event.entry)}`;
      if (this.cvChanges.has(key)) {
        continue;
      }
      this.cvChanges.set(key, event);
      inserted.push(event);
    }
    return inserted;
  }

  listCvChangesSince(sinceIso: string): AdminBotCvChangeEvent[] {
    return [...this.cvChanges.values()]
      .filter((event) => event.detected_at >= sinceIso)
      .toSorted((left, right) => left.detected_at.localeCompare(right.detected_at));
  }

  private readonly venueIndexes = new Map<
    string,
    { papers: AdminBotVenuePaper[]; indexedAt: string; model: string }
  >();

  replaceVenueIndex(
    venueId: string,
    papers: AdminBotVenuePaper[],
    indexedAt: string,
    model: string,
  ): void {
    this.venueIndexes.set(venueId, { papers: [...papers], indexedAt, model });
  }

  listVenuePapers(venueId: string): AdminBotVenuePaper[] {
    return [...(this.venueIndexes.get(venueId)?.papers ?? [])];
  }

  listVenueIndexStatuses(): Omit<AdminBotVenueIndexStatus, "label">[] {
    return [...this.venueIndexes.entries()].map(([venueId, entry]) => ({
      venue_id: venueId,
      paper_count: entry.papers.length,
      indexed_at: entry.indexedAt,
      embedding_model: entry.model,
    }));
  }

  saveLogisticsRequest(request: AdminBotLogisticsRequest): void {
    this.logisticsRequests.set(request.id, request);
  }

  getLogisticsRequest(requestId: string): AdminBotLogisticsRequest | undefined {
    return this.logisticsRequests.get(requestId);
  }

  /** Newest first, matching the sqlite store's ORDER BY so the two agree before the service sorts. */
  listLogisticsRequests(memberId?: string): AdminBotLogisticsRequest[] {
    return [...this.logisticsRequests.values()]
      .filter((request) => !memberId || request.member_id === memberId)
      .toSorted((left, right) => right.submitted_at.localeCompare(left.submitted_at));
  }

  deleteLogisticsRequest(requestId: string): boolean {
    return this.logisticsRequests.delete(requestId);
  }

  saveScheduledMemberChange(change: AdminBotScheduledMemberChange): void {
    this.scheduledMemberChanges.set(change.id, change);
  }

  /** Soonest due first, ties by entry time, matching the sqlite store's ORDER BY. */
  listScheduledMemberChanges(
    status?: AdminBotScheduledMemberChangeStatus,
  ): AdminBotScheduledMemberChange[] {
    return [...this.scheduledMemberChanges.values()]
      .filter((change) => !status || change.status === status)
      .toSorted(
        (left, right) =>
          left.due_on.localeCompare(right.due_on) ||
          left.created_at.localeCompare(right.created_at),
      );
  }

  saveRecLetterFreezeIncident(incident: AdminBotRecLetterFreezeIncident): void {
    this.recLetterFreezeIncidents.set(incident.id, incident);
  }

  /** Newest incident first, ties by entry time, matching the sqlite store's ORDER BY. */
  listRecLetterFreezeIncidents(memberId?: string): AdminBotRecLetterFreezeIncident[] {
    return [...this.recLetterFreezeIncidents.values()]
      .filter((incident) => !memberId || incident.member_id === memberId)
      .toSorted(
        (left, right) =>
          right.occurred_on.localeCompare(left.occurred_on) ||
          right.created_at.localeCompare(left.created_at),
      );
  }

  deleteRecLetterFreezeIncident(incidentId: string): boolean {
    return this.recLetterFreezeIncidents.delete(incidentId);
  }

  saveRecLetterAttestation(attestation: AdminBotRecLetterAttestation): void {
    this.recLetterAttestations.set(attestation.id, attestation);
  }

  /** Newest first, ties by id, matching the sqlite store's ORDER BY. */
  listRecLetterAttestations(memberId?: string): AdminBotRecLetterAttestation[] {
    return [...this.recLetterAttestations.values()]
      .filter((attestation) => !memberId || attestation.member_id === memberId)
      .toSorted(
        (left, right) =>
          right.created_at.localeCompare(left.created_at) || right.id.localeCompare(left.id),
      );
  }

  deleteRecLetterAttestation(attestationId: string): boolean {
    return this.recLetterAttestations.delete(attestationId);
  }

  getSettings(): AdminBotSettings | undefined {
    return this.settings;
  }

  saveSettings(settings: AdminBotSettings): void {
    this.settings = settings;
  }

  recordAudit(event: AdminBotAuditEvent): void {
    this.auditEvents.push(withApiTokenAttribution(event));
  }

  listAuditEvents(): AdminBotAuditEvent[] {
    return [...this.auditEvents];
  }

  listAuditEventsSince(type: string, fromIso: string): AdminBotAuditEvent[] {
    return this.auditEvents
      .filter((event) => event.type === type && event.timestamp >= fromIso)
      .toSorted((left, right) => left.timestamp.localeCompare(right.timestamp));
  }

  pruneAuditEventsBefore(cutoffIso: string): number {
    const before = this.auditEvents.length;
    const retained = this.auditEvents.filter((event) => event.timestamp >= cutoffIso);
    this.auditEvents.length = 0;
    this.auditEvents.push(...retained);
    return before - retained.length;
  }

  getCredentialByEmail(email: string): AdminBotMemberCredential | undefined {
    return this.credentialsByEmail.get(email.toLowerCase());
  }

  getCredentialByMemberId(memberId: string): AdminBotMemberCredential | undefined {
    return this.credentialsByMemberId.get(memberId);
  }

  listCredentialMemberIds(): string[] {
    return [...this.credentialsByMemberId.keys()];
  }

  saveCredential(credential: AdminBotMemberCredential): void {
    this.credentialsByMemberId.set(credential.member_id, credential);
    this.credentialsByEmail.set(credential.email.toLowerCase(), credential);
  }

  changePasswordAndRevokeSessions(
    memberId: string,
    expectedPasswordHash: string,
    newPasswordHash: string,
    updatedAt: string,
  ): boolean {
    const credential = this.credentialsByMemberId.get(memberId);
    if (!credential || credential.password_scrypt !== expectedPasswordHash) {
      return false;
    }
    this.saveCredential({ ...credential, password_scrypt: newPasswordHash, updated_at: updatedAt });
    this.revokeSessionsAndTokens(memberId, updatedAt, "password_changed");
    return true;
  }

  updateCredentialEmail(memberId: string, newEmail: string, updatedAt: string): void {
    const existing = this.credentialsByMemberId.get(memberId);
    if (!existing) {
      return;
    }
    // Drop the stale email->credential mapping so the old login email no longer resolves.
    this.credentialsByEmail.delete(existing.email.toLowerCase());
    const updated = {
      ...existing,
      email: newEmail.toLowerCase(),
      updated_at: updatedAt,
    };
    this.credentialsByMemberId.set(memberId, updated);
    this.credentialsByEmail.set(updated.email, updated);
  }

  changeMemberLoginEmail(
    memberId: string,
    newEmail: string,
    expectedPasswordHash: string,
    updatedAt: string,
  ): "changed" | "stale" | "taken" {
    const credential = this.credentialsByMemberId.get(memberId);
    const member = this.labMembers.get(memberId);
    if (!credential || credential.password_scrypt !== expectedPasswordHash || !member) {
      return "stale";
    }
    const email = newEmail.toLowerCase();
    const holder = this.credentialsByEmail.get(email);
    if ((holder && holder.member_id !== memberId) || this.getPendingRegistrationByEmail(email)) {
      return "taken";
    }
    this.updateCredentialEmail(memberId, email, updatedAt);
    this.labMembers.set(memberId, { ...member, email, updated_at: updatedAt });
    return "changed";
  }

  saveAccountRegistration(registration: AdminBotAccountRegistration): void {
    this.registrations.set(registration.id, registration);
  }

  trySavePendingRegistration(registration: AdminBotAccountRegistration): boolean {
    if (registration.status !== "pending") {
      throw new Error("only pending registrations can be inserted here");
    }
    if (
      this.registrations.has(registration.id) ||
      this.getCredentialByEmail(registration.email) ||
      (registration.kind === "claim" &&
        registration.member_id &&
        this.getCredentialByMemberId(registration.member_id)) ||
      this.getPendingRegistrationByEmail(registration.email) ||
      (registration.kind === "claim" &&
        registration.member_id &&
        this.getPendingRegistrationByMemberId(registration.member_id))
    ) {
      return false;
    }
    this.registrations.set(registration.id, registration);
    return true;
  }

  getAccountRegistration(id: string): AdminBotAccountRegistration | undefined {
    return this.registrations.get(id);
  }

  listAccountRegistrations(status?: AdminBotRegistrationStatus): AdminBotAccountRegistration[] {
    const all = [...this.registrations.values()].toSorted((left, right) =>
      left.created_at.localeCompare(right.created_at),
    );
    return status ? all.filter((entry) => entry.status === status) : all;
  }

  updateAccountRegistrationDecision(
    id: string,
    status: AdminBotRegistrationStatus,
    decidedBy: string,
    decidedAt: string,
  ): boolean {
    const registration = this.registrations.get(id);
    if (!registration || registration.status !== "pending") {
      return false;
    }
    this.registrations.set(id, {
      ...registration,
      status,
      decided_by: decidedBy,
      decided_at: decidedAt,
    });
    return true;
  }

  tryApproveRegistration(
    id: string,
    decidedBy: string,
    decidedAt: string,
    preparedMember?: AdminBotLabMember,
  ): { ok: true; member_id: string } | { ok: false; reason: "not_pending" | "conflict" } {
    const registration = this.registrations.get(id);
    if (!registration || registration.status !== "pending") {
      return { ok: false, reason: "not_pending" };
    }
    const memberId = registration.kind === "claim" ? registration.member_id : preparedMember?.id;
    if (
      !memberId ||
      (registration.kind === "signup" && (!preparedMember || this.labMembers.has(memberId))) ||
      (registration.kind === "claim" && !this.labMembers.has(memberId)) ||
      this.credentialsByMemberId.has(memberId) ||
      this.credentialsByEmail.has(registration.email.toLowerCase())
    ) {
      return { ok: false, reason: "conflict" };
    }
    if (preparedMember && registration.kind === "signup") {
      this.labMembers.set(memberId, preparedMember);
    }
    this.saveCredential({
      member_id: memberId,
      email: registration.email,
      password_scrypt: registration.password_scrypt,
      claimed_at: decidedAt,
      updated_at: decidedAt,
    });
    this.registrations.set(id, {
      ...registration,
      status: "approved",
      decided_by: decidedBy,
      decided_at: decidedAt,
    });
    return { ok: true, member_id: memberId };
  }

  getPendingRegistrationByEmail(email: string): AdminBotAccountRegistration | undefined {
    const lowered = email.toLowerCase();
    return [...this.registrations.values()].find(
      (entry) => entry.status === "pending" && entry.email.toLowerCase() === lowered,
    );
  }

  getPendingRegistrationByMemberId(memberId: string): AdminBotAccountRegistration | undefined {
    return [...this.registrations.values()].find(
      (entry) => entry.status === "pending" && entry.member_id === memberId,
    );
  }

  saveSession(session: AdminBotAuthSession): void {
    this.sessions.set(session.token_hash, session);
  }

  saveSessionIfCredentialCurrent(
    session: AdminBotAuthSession,
    expectedPasswordHash: string,
  ): boolean {
    if (
      this.credentialsByMemberId.get(session.member_id)?.password_scrypt !== expectedPasswordHash ||
      this.sessions.has(session.token_hash)
    ) {
      return false;
    }
    this.sessions.set(session.token_hash, session);
    return true;
  }

  getSession(tokenHash: string): AdminBotAuthSession | undefined {
    return this.sessions.get(tokenHash);
  }

  touchSession(tokenHash: string, lastSeenAt: string): void {
    const session = this.sessions.get(tokenHash);
    if (session) {
      session.last_seen_at = lastSeenAt;
    }
  }

  revokeSession(tokenHash: string, revokedAt: string): void {
    const session = this.sessions.get(tokenHash);
    if (session) {
      session.revoked_at = revokedAt;
    }
  }

  revokeSessionsForMember(memberId: string, revokedAt: string): void {
    this.revokeSessionsAndTokens(memberId, revokedAt, "signed_out_everywhere");
  }

  private revokeSessionsAndTokens(memberId: string, revokedAt: string, reason: string): void {
    for (const session of this.sessions.values()) {
      if (session.member_id === memberId && !session.revoked_at) {
        session.revoked_at = revokedAt;
      }
    }
    this.revokeApiTokensForMember(memberId, revokedAt, reason);
  }

  // Tokens are copied in and out, as a database would: a caller holding one cannot change the store.
  saveApiToken(token: AdminBotApiToken): void {
    if ([...this.apiTokens.values()].some((held) => held.token_hash === token.token_hash)) {
      throw new Error("api token hash already stored");
    }
    this.apiTokens.set(token.id, structuredClone(token));
  }

  getApiTokenByHash(tokenHash: string): AdminBotApiToken | undefined {
    const token = [...this.apiTokens.values()].find((held) => held.token_hash === tokenHash);
    return token ? structuredClone(token) : undefined;
  }

  getApiToken(id: string): AdminBotApiToken | undefined {
    const token = this.apiTokens.get(id);
    return token ? structuredClone(token) : undefined;
  }

  listApiTokensForMember(memberId: string): AdminBotApiToken[] {
    return [...this.apiTokens.values()]
      .filter((token) => token.member_id === memberId)
      .toSorted((left, right) => right.created_at.localeCompare(left.created_at))
      .map((token) => structuredClone(token));
  }

  touchApiToken(id: string, usage: AdminBotApiTokenUsage): void {
    const token = this.apiTokens.get(id);
    if (token) {
      this.apiTokens.set(id, { ...token, ...structuredClone(usage) });
    }
  }

  revokeApiToken(id: string, revokedAt: string, reason: string): boolean {
    const token = this.apiTokens.get(id);
    if (!token || token.revoked_at) {
      return false;
    }
    this.apiTokens.set(id, { ...token, revoked_at: revokedAt, revoked_reason: reason });
    return true;
  }

  revokeApiTokensForMember(memberId: string, revokedAt: string, reason: string): number {
    let revoked = 0;
    for (const token of this.apiTokens.values()) {
      if (token.member_id === memberId && this.revokeApiToken(token.id, revokedAt, reason)) {
        revoked += 1;
      }
    }
    return revoked;
  }

  savePasswordReset(reset: AdminBotPasswordReset): void {
    this.passwordResets.set(reset.token_hash, { ...reset });
  }

  getPasswordResetByTokenHash(tokenHash: string): AdminBotPasswordReset | undefined {
    return this.passwordResets.get(tokenHash);
  }

  markPasswordResetsUsedForMember(memberId: string, usedAt: string): void {
    for (const reset of this.passwordResets.values()) {
      if (reset.member_id === memberId && !reset.used_at) {
        reset.used_at = usedAt;
      }
    }
  }

  consumePasswordResetAndRevokeSessions(
    tokenHash: string,
    newPasswordHash: string,
    usedAt: string,
  ): boolean {
    const reset = this.passwordResets.get(tokenHash);
    const credential = reset && this.credentialsByMemberId.get(reset.member_id);
    if (!reset || reset.used_at || reset.expires_at <= usedAt || !credential) {
      return false;
    }
    this.saveCredential({ ...credential, password_scrypt: newPasswordHash, updated_at: usedAt });
    this.markPasswordResetsUsedForMember(reset.member_id, usedAt);
    this.revokeSessionsAndTokens(reset.member_id, usedAt, "password_reset");
    return true;
  }

  pruneSessionsBefore(cutoffIso: string): number {
    let removed = 0;
    for (const [tokenHash, session] of this.sessions) {
      if (session.expires_at < cutoffIso) {
        this.sessions.delete(tokenHash);
        removed += 1;
      }
    }
    return removed;
  }

  savePaperWeeklyUpdate(update: AdminBotPaperWeeklyUpdate): void {
    this.paperWeeklyUpdates.set(
      `${update.paper_id}\u0000${update.member_id}\u0000${update.week_start}`,
      update,
    );
  }

  listPaperWeeklyUpdates(params?: {
    paperId?: string;
    memberId?: string;
    weekStart?: string;
  }): AdminBotPaperWeeklyUpdate[] {
    return [...this.paperWeeklyUpdates.values()]
      .filter(
        (update) =>
          (!params?.paperId || update.paper_id === params.paperId) &&
          (params?.memberId === undefined || update.member_id === params.memberId) &&
          (!params?.weekStart || update.week_start === params.weekStart),
      )
      .toSorted(
        (left, right) =>
          right.week_start.localeCompare(left.week_start) ||
          left.member_id.localeCompare(right.member_id),
      );
  }

  saveFeedback(entry: AdminBotFeedbackEntry): void {
    this.feedback.set(entry.id, entry);
  }

  listFeedback(featureId?: string): AdminBotFeedbackEntry[] {
    return [...this.feedback.values()]
      .filter((entry) => !featureId || entry.feature_id === featureId)
      .toSorted((left, right) => right.updated_at.localeCompare(left.updated_at));
  }

  saveSlackConnectInvite(invite: AdminBotSlackConnectInvite): void {
    this.slackConnectInvites.set(slackConnectInviteKey(invite.email, invite.channel_id), invite);
  }

  getSlackConnectInvite(email: string, channelId: string): AdminBotSlackConnectInvite | undefined {
    return this.slackConnectInvites.get(slackConnectInviteKey(email, channelId));
  }

  saveSlackChannelNamingRecord(record: AdminBotSlackChannelNamingRecord): void {
    this.slackChannelNaming.set(record.channel_id, record);
  }

  getSlackChannelNamingRecord(channelId: string): AdminBotSlackChannelNamingRecord | undefined {
    return this.slackChannelNaming.get(channelId);
  }

  listSlackChannelNamingRecords(): AdminBotSlackChannelNamingRecord[] {
    return [...this.slackChannelNaming.values()].toSorted((left, right) =>
      left.first_seen_at.localeCompare(right.first_seen_at),
    );
  }

  deleteSlackChannelNamingRecord(channelId: string): boolean {
    return this.slackChannelNaming.delete(channelId);
  }
}

function badgeAssignmentKey(memberId: string, badgeId: string): string {
  return `${memberId}\u0000${badgeId}`;
}

// Both logs read newest-first everywhere, matching the `ORDER BY at DESC, rowid DESC` their SQLite
// tables are indexed for -- the two stores are meant to be indistinguishable to the service.
//
// The tie-break is not decoration. Two writes inside the same millisecond are ordinary here: one
// profile save stamps every changed field with a single `now`, so a member editing three fields
// produces three rows that compare equal. Ordering those by timestamp alone leaves the newest row
// undefined, and "who touched this last" is exactly the question this table exists to answer. The
// caller's insertion order is the real sequence, so equal timestamps fall back to it, reversed.
function recentFirst<T extends { at: string }>(events: T[], limit?: number): T[] {
  const sorted = events
    .map((event, index) => ({ event, index }))
    .toSorted(
      (left, right) => right.event.at.localeCompare(left.event.at) || right.index - left.index,
    )
    .map((entry) => entry.event);
  return typeof limit === "number" ? sorted.slice(0, limit) : sorted;
}
