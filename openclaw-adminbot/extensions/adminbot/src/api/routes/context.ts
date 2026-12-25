import type { CheckinCalendarReader } from "../../connectors/calendar-checkin.js";
import type {
  CalendarMembershipReader,
  CalendarAccessReader,
} from "../../connectors/calendar-membership.js";
import type { MailThreadReader } from "../../connectors/gmail-threads.js";
import type { RaListGoogle } from "../../connectors/gog-drive-comments.js";
import type { PaperMentorUploadReviewer } from "../../connectors/papermentor-uploads.js";
// What every route is handed: the principal the request resolved to, the service and its
// connectors (AdminBotRouteContext), and the options createAdminBotMockService builds them from.
//
// Cut from server.ts. Types only, so any route module may import it without a cycle.
import type { PdfReferenceChecker } from "../../connectors/reference-check.js";
import type { SlackChannelCheck } from "../../connectors/slack-channel-check.js";
import type {
  SlackConversationReader,
  SlackReactionReader,
} from "../../connectors/slack-conversations.js";
import type { AdminBotDriveProbe } from "../../contracts/drive-links.js";
import type { OpenReviewSubmissionReader } from "../../contracts/openreview-citation-checks.js";
import type { AdminBotArtifactProbe } from "../../contracts/paper-artifact-links.js";
import type { AiTextScorer } from "../../contracts/paper-integrity-checks.js";
import type { ReferenceScanDependencies } from "../../contracts/reference-scans.js";
import type { AdminBotCvScanDeps } from "../../cv-scan.js";
import type { LlmLoadRouter } from "../../kernel/llm-router.js";
import { ReferenceScans } from "../../kernel/reference-scans.js";
import type { ActiveChannelReader } from "../../kernel/service.active-channels.js";
import { AdminBotService, type AdminBotServiceStore } from "../../kernel/service.js";
import type { AdminBotActionExecutor, AdminBotServiceOptions } from "../../kernel/service.js";
import type { PublicChannelInactivityReader } from "../../kernel/service.public-channel-inactivity.js";
import type { ApiUsageLog } from "../../persistence/api-usage.js";
import type { createCollaboratorChatRequestStore } from "../../persistence/collaborator-chat-requests.js";
import type { ErrorLog } from "../../persistence/error-log.js";
import type { FailedExternalRequestLedger } from "../../persistence/failed-requests.js";
import type { MemberDraftStore } from "../../persistence/member-drafts.js";
import type { AdminBotPrivacyBroker } from "../../privacy/broker.js";
import { createLocalChat } from "../../privacy/local-chat.js";
import type { AdminBotSensitiveInfoDocument } from "../../privacy/sensitive-info-doc.js";
import type { FieldUpdateParser } from "../../workflows/field-updates/parse.js";
import type { AdminBotApiTokenService } from "../../workflows/identity/api-tokens.js";
import {
  AdminBotAuthService,
  type AdminBotMemberPrincipal,
} from "../../workflows/identity/auth.js";
import type { ExternalSlackUserReader } from "../../workflows/members/external-slack-photos.js";
import type { LocationSheetSyncConfig } from "../../workflows/members/location-sheet-sync.js";
import type { OneOnOneFolderReader } from "../../workflows/members/one-on-one-folder.js";
import type { SlackDirectoryReader } from "../../workflows/members/slack-roster-sync.js";
import type { CalendarInviteRunner } from "../../workflows/onboarding/calendar-invite.js";
import type { AdminBotOnboardingSender } from "../../workflows/onboarding/guide-sender.js";
import type { AdminBotOnboardingSenderOptions } from "../../workflows/onboarding/guide-sender.js";
import { IclrIntegrityWatch } from "../../workflows/papers/iclr-integrity-watch.js";
import type { ImportColumnMapper } from "../../workflows/papers/import-columns.js";
import type { PublicationMailingRunner } from "../../workflows/papers/mailing-list-email.js";
import { OpenReviewCitationWatch } from "../../workflows/papers/openreview-citation-watch.js";
import type { OpenReviewPaperSyncSourceDeps } from "../../workflows/papers/openreview-paper-sync-sources.js";
import type { AdminBotOpenReviewWorkflow } from "../../workflows/papers/openreview-workflow.js";
import type { OutreachConfig } from "../../workflows/papers/paper-outreach.js";
import type { AdminBotReimbursementWorkflow } from "../../workflows/reimbursements/workflow.js";
import type { AcceptanceSheet } from "../acceptance-sheet.js";
import type { CallSheetSource } from "../call-sheet-config.js";
import type { MeetingCheckinSignin } from "../meeting-checkin-signin.js";
import type { createNotificationDraftHandler } from "../notification-drafts.js";
import { createPdfReferenceCheckHandler } from "../pdf-reference-check.js";
import type { MeetingCheckinLimiter } from "../server.meeting-checkin.js";
import type { MemberSheetSource } from "../server.member-sheet.js";
import type { DcsRosterSheetSource } from "../server.member-type-change.js";
import { createPublicDeadlineLimiter } from "../server.public-deadline-proposals.js";

export type AdminBotPrincipal =
  | { kind: "service" }
  | { kind: "anonymous"; ip?: string }
  | AdminBotMemberPrincipal;

export type AdminBotRouteContext = {
  notificationDrafts: ReturnType<typeof createNotificationDraftHandler>;
  // A restart invalidates outstanding packages: regenerate and review against the current rules.
  reimbursementSigningKey: Buffer;
  memberDrafts: MemberDraftStore;
  collaboratorChats: ReturnType<typeof createCollaboratorChatRequestStore>;
  service: AdminBotService;
  // The raw store, for the CV change ledger. Everything else goes through the service; this is
  // append-only bookkeeping with no policy of its own, so it does not earn a service method.
  store: AdminBotServiceStore;
  auth: AdminBotAuthService;
  apiTokens: AdminBotApiTokenService;
  privacyBroker: AdminBotPrivacyBroker;
  localChat: ReturnType<typeof createLocalChat>;
  sensitiveInfo: AdminBotSensitiveInfoDocument;
  runEmailAutomation?: () => Promise<unknown>;
  reimbursementWorkflow?: AdminBotReimbursementWorkflow;
  openReviewWorkflow?: AdminBotOpenReviewWorkflow;
  /** Where the paper OpenReview sync reads its evidence; absent reads only what a call sends. */
  openReviewPaperSources?: OpenReviewPaperSyncSourceDeps;
  fetchSlackLocations?: (slackUserIds: string[]) => Promise<ReadonlyMap<string, string>>;
  cvScanDeps?: AdminBotCvScanDeps;
  cvDigestPublisher?: AdminBotCvDigestPublisher;
  /** Mirrors one member's location history into a private sheet. Absent when not configured. */
  locationSheetSync?: LocationSheetSyncConfig;
  /** The IP geolocation provider's required credit, sent with the member map. Absent when off. */
  ipGeolocationAttribution?: import("../../connectors/ip-geolocation.js").IpGeolocationAttribution;
  /**
   * Which IP geolocation provider is configured, for the admin map's status line. Absent in a
   * context built without one (tests), which the map reports as unknown rather than off.
   */
  ipGeolocationProvider?: "mmdb" | "ipinfo" | "off";
  /** GeoNames' credit, sent with the member map when the reverse geocoder is configured. */
  placeAttribution?: { text: string; url: string };
  /** Sends the publication digest. Absent leaves /papers/mailing-list/send answering 503. */
  publicationMailingRunner?: PublicationMailingRunner;
  /** Who each research-outreach outlet is sent to. Empty leaves every outlet copy-only. */
  outreachConfig: OutreachConfig;
  /** The lab's acceptance tab. Absent leaves /papers/outreach/acceptance-sheet answering 503. */
  acceptanceSheet?: AcceptanceSheet;
  /** Reviews a zip a member uploads in the PaperMentor tab. Absent, the tab says it is not set up. */
  paperMentorUploadReviewer?: PaperMentorUploadReviewer;
  venuePapersReader?: import("../../connectors/openreview-notes.js").OpenReviewNotesReader;
  // Always present: the server builds both from the environment, and an absent embedder would
  // make every search path optional-chained for a case that cannot happen.
  embedder: import("../../connectors/embeddings.js").Embedder;
  embeddingModel: string;
  workshopMatcher: import("../../workflows/papers/workshop-nudges.js").WorkshopMatcher;
  workshopNudgeNow: () => Date;
  fetchSlackTimezones?: (slackUserIds: string[]) => Promise<ReadonlyMap<string, string | null>>;
  // Counts each member's messages in the activity window, by reading the channels the lab tracks.
  fetchSlackMessageCounts?: (
    slackUserIds: string[],
    channelIds: string[],
  ) => Promise<ReadonlyMap<string, number>>;
  resolveSlackUserIdsByEmail?: (emails: string[]) => Promise<ReadonlyMap<string, string>>;
  // The RA List's rows and comments (routes/ra-list-intake.ts). Unset, those routes answer 503.
  raListGoogle?: RaListGoogle;
  readCalendarMembership?: CalendarMembershipReader;
  readCalendarAccess?: CalendarAccessReader;
  // Reads the lab calendar's recurring meetings for check-in links. Unset, links are set by hand.
  readCheckinCalendar?: CheckinCalendarReader;
  // Whether a public check-in address answers without a sign-in; tests pass their own.
  probeCheckinPage?: (url: string) => Promise<boolean>;
  readActiveChannels?: ActiveChannelReader;
  readPublicChannels?: PublicChannelInactivityReader;
  readSlackDirectory?: SlackDirectoryReader;
  readExternalSlackUsers?: ExternalSlackUserReader;
  readMailThreads?: MailThreadReader;
  readSlackConversation?: SlackConversationReader;
  readSlackReactions?: SlackReactionReader;
  parseFieldUpdate?: FieldUpdateParser;
  slackPlaceholderUserIds?: ReadonlySet<string>;
  fetchSlackChannelNames?: () => Promise<string[]>;
  checkSlackChannels?: (names: string[]) => Promise<SlackChannelCheck[]>;
  readCalendarEvents?: import("../../workflows/calendar/events.js").CalendarEventsReader;
  draftCalendarEvent?: import("../../workflows/calendar/event-draft.js").EventDraftRunner;
  /** Suggests a mapping for import columns the local pass could not place. */
  importColumnMapper?: ImportColumnMapper;
  // Generates a LinkedIn announcement draft from a paper PDF. Nothing it returns is persisted.
  draftLinkedInPost: import("../../connectors/social-draft.js").LinkedInDraftRunner;
  draftXPost: import("../../connectors/social-draft.js").XDraftRunner;
  readArxivPdfBase64: (id: string) => Promise<string>;
  /**
   * Downloads one Drive file and returns it base64-encoded.
   *
   * Injected rather than imported so the route stays testable without a Google session, and so the
   * one place that shells out to gog for this is the host wiring. Absent means the deployment
   * cannot fetch a PDF for itself, and the route says so instead of pretending.
   */
  readDrivePdfBase64?: (fileId: string) => Promise<string>;
  memberSheet?: AdminBotMemberSheetSource;
  /** The DCS roster sheet a role change files a row on. Absent: the step reports it unconfigured. */
  dcsRoster?: DcsRosterSheetSource;
  callSheet?: CallSheetSource;
  /** The Membership grid and call-queue preview, kept between page views. */
  sheetPageReads?: import("../sheet-page-reads.js").SheetPageReads;
  /** Resolved switch: does a submitted meeting request propose its own call-sheet row? */
  autoQueueMeetingRequests: boolean;
  labCalendar: import("../../workflows/calendar/lab-calendar.js").AdminBotLabCalendar;
  /** Grants lab-calendar read access, silently. Shared with auth so both use one runner. */
  inviteToLabCalendar: CalendarInviteRunner;
  serviceToken?: string;
  paperMentorToken?: string;
  devicePairingApprover?: DevicePairingApprover;
  deviceTokenIssuer?: DeviceTokenIssuer;
  referenceScans: ReferenceScans;
  checkUploadedPdf: ReturnType<typeof createPdfReferenceCheckHandler>;
  /** The PDF checkers this host can run, for the PaperMentor tab's PDF-only check. */
  referenceCheckers: ReadonlyArray<"references-validation" | "gptzero">;
  openReviewCitationWatch?: OpenReviewCitationWatch;
  iclrIntegrityWatch?: IclrIntegrityWatch;
  onboardingSender: AdminBotOnboardingSender;
  allowedOrigins: Set<string>;
  refusedOrigins: Set<string>;
  anonymousRateLimiter: AnonymousRateLimiter;
  publicDeadlineLimiter: ReturnType<typeof createPublicDeadlineLimiter>;
  meetingCheckinLimiter: MeetingCheckinLimiter;
  meetingCheckinSignin: MeetingCheckinSignin;
  // Only true when this process is known to sit behind a trusted reverse proxy (Render, Fly,
  // etc.) that sets X-Forwarded-For itself. Otherwise a caller could hand-write that header to
  // spoof the IP rate-limiting and login-location keys off of — see remoteIp().
  trustProxyHeaders: boolean;
  /**
   * Member ids who may approve or reject new members alongside the PI. See
   * `canDecideNewMembers` in guards.ts for what this does and does not grant.
   */
  memberApproverIds: readonly string[];
  /**
   * Member ids who may give the PI's paper review alongside her. See `canGivePiReview` in
   * guards.ts for what this does and does not grant.
   */
  piApproverIds: readonly string[];
  llmRouter: LlmLoadRouter;
  failedRequestLedger: FailedExternalRequestLedger;
  /** Browser and route-handler errors, one row per problem. See contracts/error-log.ts. */
  errorLog: ErrorLog;
  /** One row per authenticated request, admin-read. See contracts/api-usage.ts. */
  apiUsage: ApiUsageLog;
};

/**
 * Where the CV digest is published, and how.
 *
 * `documentUrl` travels with the writer rather than being derived at the call site so the console
 * can link straight to what it just rewrote, without the UI having to know how a Docs URL is
 * spelled.
 */
export type AdminBotCvDigestPublisher = {
  documentUrl: string;
  publish: (markdown: string) => Promise<void>;
};

/**
 * The lab's member spreadsheet, as the Membership grid reads it.
 *
 * The id and tab travel with the reader so the UI can link to the sheet it is showing and so the
 * write path can address cells in it, without either side having to know how the deployment was
 * configured.
 */
export type AdminBotMemberSheetSource = MemberSheetSource;

export type DeviceTokenIssuance =
  | { ok: true; token: string; scopes: string[] }
  | {
      ok: false;
      reason: "unsupported" | "failed";
      message?: string;
    };

export type DeviceTokenIssuer = (params: {
  deviceId: string;
  publicKey: string;
  platform?: string;
  deviceFamily?: string;
  displayName?: string;
  allowedScopes: readonly string[];
  memberId?: string;
}) => Promise<DeviceTokenIssuance>;

export type DevicePairingApproval =
  | { ok: true }
  | {
      ok: false;
      reason: "unknown_request" | "scope_exceeds_privilege" | "failed";
      message?: string;
    };

export type DevicePairingApprover = (params: {
  requestId: string;
  allowedScopes: readonly string[];
}) => Promise<DevicePairingApproval>;

export type AnonymousRateLimiter = { check(ip: string | undefined): boolean };

export type AdminBotMockServiceOptions = {
  /** The service clock (AdminBotServiceOptions.now); tests pin it. */
  now?: () => Date;
  /** Pause between nudge campaign DMs (AdminBotServiceOptions.nudgeCampaignPaceMs); tests set 0. */
  nudgeCampaignPaceMs?: number;
  databasePath?: string;
  auditRetentionDays?: number;
  executor?: AdminBotActionExecutor;
  privacyBroker?: AdminBotPrivacyBroker;
  localChat?: ReturnType<typeof createLocalChat>;
  sensitiveInfoPath?: string;
  sensitiveInfoDocument?: AdminBotSensitiveInfoDocument;
  emailAutomationRunner?: () => Promise<unknown>;
  reimbursementWorkflow?: AdminBotReimbursementWorkflow;
  serviceToken?: string;
  /** Opens POST /papermentor/author-affiliations and nothing else. Unset, that route is 404. */
  paperMentorToken?: string;
  gatewayToken?: string;
  gatewayUrl?: string;
  // Free-tier IPinfo Lite token, used to stamp a coarse (country-level) location on a member's
  // record from the IP their most recent successful login came from. Falls back to
  // process.env.IPINFO_TOKEN; absent either way, login location just never gets recorded.
  ipinfoToken?: string;
  // Path to a MaxMind-format city database (DB-IP City Lite or GeoLite2-City), preferred over
  // IPinfo when set. Falls back to process.env.ADMINBOT_GEOIP_MMDB_PATH. See
  // scripts/adminbot-geoip-refresh.sh and docs/tools/adminbot-geoip.md.
  geoipMmdbPath?: string;
  // Directory holding GeoNames cities1000.txt and admin1CodesASCII.txt, for the "Use my precise
  // location" control and the map's device cities. Falls back to process.env.ADMINBOT_GEONAMES_DIR.
  // See deploy/aurora/install-geonames.sh.
  geonamesDir?: string;
  // Trust X-Forwarded-For for the caller's IP (rate limiting, login-location) instead of the raw
  // socket address. Only safe when this process is only reachable through a proxy that sets that
  // header itself (Render, Fly, etc.) — falls back to process.env.ADMINBOT_TRUST_PROXY === "1".
  trustProxyHeaders?: boolean;
  // Members who approve or reject new members alongside the PI. Falls back to
  // process.env.ADMINBOT_MEMBER_APPROVER_IDS (comma-separated member ids). Host configuration
  // rather than a /settings field on purpose: an admin who could edit the list could grant
  // themselves the decision the PI gate exists to keep from admins.
  memberApproverIds?: readonly string[];
  // Members who approve publication and mark paper feedback reviewed alongside the PI. Falls back
  // to process.env.ADMINBOT_PI_APPROVER_IDS, and is host configuration for the same reason.
  piApproverIds?: readonly string[];
  // Admins to promote to maintainer at startup while the lab has no maintainer at all (see
  // workflows/identity/maintainer-bootstrap.ts). Falls back to ADMINBOT_BOOTSTRAP_MAINTAINERS, then
  // to the rollout defaults. Host configuration because an admin must never be able to name
  // themselves.
  bootstrapMaintainerIds?: readonly string[];
  referenceScanDependencies?: ReferenceScanDependencies;
  pdfReferenceChecker?: PdfReferenceChecker;
  // Automatic citation checks of the OpenReview account's own submissions. Injecting a reader
  // enables them; otherwise they need ADMINBOT_OPENREVIEW_CITATION_CHECKS=1 plus credentials.
  openReviewSubmissionReader?: OpenReviewSubmissionReader;
  citationWatchChecker?: PdfReferenceChecker;
  citationWatchNotifyEmail?: string;
  // The ICLR pre-deadline integrity check. Injecting a scorer enables it (with the reader above);
  // otherwise it needs ADMINBOT_ICLR_INTEGRITY_CHECKS=1, PANGRAM_API_KEY and OpenReview credentials.
  aiTextScorer?: AiTextScorer;
  integrityTextExtractor?: (pdf: Uint8Array) => Promise<string>;
  // Injected so the composition root owns the Slack dependency: the invite needs the Slack
  // extension's write client, and a bundled plugin importing another plugin is what the
  // extensions boundary forbids.
  onboardingSender?: AdminBotOnboardingSender;
  inviteToSlackConnect?: import("../../workflows/onboarding/guide-sender.js").SlackConnectInviter;
  allowedOrigins?: string[];
  // Fetch/extract/model steps behind the admin CV scan. Injected so tests can drive the scan
  // without a network fetch, a python interpreter, or a running local model.
  cvScanDeps?: AdminBotCvScanDeps;
  // Publishes the rendered CV digest to its Google Doc. Injected so tests never shell out to
  // `gog`, and so a deployment without a configured document simply has no job rather than a
  // button that fails at the CLI.
  cvDigestPublisher?: AdminBotCvDigestPublisher;
  // The private location-history sheet. Injected so tests never shell out to `gog`.
  locationSheetSync?: LocationSheetSyncConfig;
  /** Sends the publication digest. Absent leaves /papers/mailing-list/send answering 503. */
  publicationMailingRunner?: PublicationMailingRunner;
  // Research outreach recipients, otherwise parsed from ADMINBOT_OUTREACH_CONFIG. Injected so a
  // test never reads a developer's environment.
  outreachConfig?: OutreachConfig;
  // The acceptance tab, otherwise built from ADMINBOT_ACCEPTANCE_SHEET_URL. Injected so tests
  // never shell out to `gog` or touch a real spreadsheet.
  acceptanceSheet?: AcceptanceSheet;
  // Runs papermentor-pdf on this host for the PaperMentor tab's uploads. Injected so tests never
  // spawn a review; otherwise built from ADMINBOT_PAPERMENTOR_PDF_DIR, and absent while that is unset.
  paperMentorUploadReviewer?: PaperMentorUploadReviewer;
  // Reads a venue's accepted papers from OpenReview, and turns text into vectors. Injected so the
  // conference-paper tool is testable without a network and so a deployment without OpenReview
  // credentials simply has no index job rather than a button that fails inside a connector.
  venuePapersReader?: import("../../connectors/openreview-notes.js").OpenReviewNotesReader;
  embedder?: import("../../connectors/embeddings.js").Embedder;
  embeddingModel?: string;
  workshopMatcher?: import("../../workflows/papers/workshop-nudges.js").WorkshopMatcher;
  workshopNudgeNow?: () => Date;
  // Overrides the default `gws` CLI-backed calendar invite runner — used by tests to avoid
  // shelling out to a real `gws` binary.
  calendarInviteRunner?: (email: string) => Promise<void>;
  // Reads upcoming events for the Calendar tab. Injected so tests never shell out to `gog`, and
  // so a deployment without the CLI simply has no picker rather than a broken route.
  calendarEventsReader?: import("../../workflows/calendar/events.js").CalendarEventsReader;
  // Drafts an event from a sentence. Defaults to the privacy broker, so a prompt naming a member
  // gets the same placeholder treatment every other reasoning task gets.
  calendarEventDrafter?: import("../../workflows/calendar/event-draft.js").EventDraftRunner;
  /** Maps leftover import columns with the local model. Injected so tests need no tunnel. */
  importColumnMapper?: ImportColumnMapper;
  // Same for the `gog` CLI-backed "your account is approved" email.
  accountApprovedEmailRunner?: (params: { email: string; name?: string }) => Promise<void>;
  passwordResetEmailRunner?: (params: {
    email: string;
    name?: string;
    token: string;
    expiresInMinutes: number;
  }) => Promise<void>;
  // Generates a LinkedIn announcement draft from a paper PDF. Injected so tests can assert the
  // route without an OpenRouter round trip; defaults to the real connector.
  linkedInDraftRunner?: import("../../connectors/social-draft.js").LinkedInDraftRunner;
  xDraftRunner?: import("../../connectors/social-draft.js").XDraftRunner;
  readArxivPdfBase64?: (id: string) => Promise<string>;
  /** Reads one Drive file as base64, so a draft can use the PDF the paper already names. */
  readDrivePdfBase64?: (fileId: string) => Promise<string>;
  /**
   * Asks Google whether a Drive file is really there, for the evidence-verification pass.
   *
   * Injected for the same reason `readDrivePdfBase64` is: reaching Google is the composition
   * layer's job, and a deployment without an account simply leaves this unset -- the pass then
   * confirms nothing rather than marking every link as broken.
   */
  driveProbe?: AdminBotDriveProbe;
  /** The 1:1 folder check's Drive reads (AdminBotServiceOptions.oneOnOneFolderReader). */
  oneOnOneFolderReader?: OneOnOneFolderReader;
  /** AdminBotServiceOptions.oneOnOneFolderCheckDelayMs; tests set it. */
  oneOnOneFolderCheckDelayMs?: number;
  /**
   * The deck whose working-groups slide follows the roster. Unset means the preview and apply
   * routes answer 503 and profile saves schedule nothing.
   */
  slidesWorkingGroups?: import("../../contracts/google-slides.js").SlidesWorkingGroupsSource;
  /** Asks arXiv and OpenReview about a paper's public record; unset means those slots go unchecked. */
  arxivProbe?: AdminBotArtifactProbe;
  openReviewProbe?: AdminBotArtifactProbe;
  /**
   * The lab's member spreadsheet, as the Membership tab's grid reads and writes it.
   *
   * Injected rather than imported for the same reason as readDrivePdfBase64: the route stays
   * testable without a Google session, and the one place that shells out to gog is the host
   * wiring. Absent means this deployment has no roster to show, and the route says so.
   */
  memberSheet?: AdminBotMemberSheetSource;
  /**
   * The tab Zhijing's WhatsApp call queue lives on. Injected on the same terms as `memberSheet`.
   */
  callSheet?: CallSheetSource;
  /**
   * Propose a call-sheet row the moment a `book_meeting` request is submitted.
   *
   * Defaults on (ADMINBOT_CALL_SHEET_AUTO_QUEUE=0 turns it off). Route tests that submit meeting
   * requests pass false: the push checks a doc-prep link over the network and reads the workbook,
   * and neither belongs in a test about who the wire lets in.
   */
  autoQueueMeetingRequests?: boolean;
  // Overrides the DCS roster-sheet recorder outright (tests use this to assert on the call
  // without touching a real spreadsheet). If unset, dcsRosterSheetId decides whether one gets
  // built at all.
  dcsRosterRecorder?: AdminBotOnboardingSenderOptions["addDcsRosterRow"];
  // The spreadsheet new full members and major coauthors are filed on. Absent in unit/mock setups,
  // which leaves the filing unwired (no attempt, no audit event) rather than half-working -- the
  // same shape the retired DCS form script had, for the same reason.
  dcsRosterSheetId?: string;
  /**
   * The department's taken login names, read live from apps0's `/etc/passwd` before a new DCS
   * username is written (`connectors/apps0-passwd.ts`). The host wires the SSH reader; tests pass
   * a list. Unset leaves the check unwired, and every filing that has to pick a name refuses --
   * there is no default here, so a test run cannot SSH to the department by omission.
   */
  dcsDepartmentUsernames?: () => Promise<Iterable<string>>;
  /**
   * The DCS roster sheet as the role-change step reads it and the `dcs_roster.add_row` arm writes
   * it. Overrides the gog-backed one built from `dcsRosterSheetId`, so a test can see the row
   * without a Google session.
   */
  dcsRosterSheet?: DcsRosterSheetSource & {
    append: (spreadsheetId: string, rows: string[][]) => Promise<void>;
  };
  llmRouter?: LlmLoadRouter;
  failedRequestLedger?: FailedExternalRequestLedger;
  errorLog?: ErrorLog;
  apiUsage?: ApiUsageLog;
  // Approves a pending gateway device pairing on behalf of a signed-in member. Injected from the
  // repo-root composition layer (start-adminbot.mjs) so the extension never imports core
  // device-pairing internals. `allowedScopes` is the ceiling derived from the member's privilege;
  // the approver must not grant beyond it. Absent in unit/mock setups that don't test pairing.
  devicePairingApprover?: DevicePairingApprover;
  // Pairs a member's browser device and mints a gateway token bound to it, so the browser never
  // needs the shared gateway secret to open its first connection. Injected from the repo-root
  // composition layer for the same boundary reason as devicePairingApprover.
  deviceTokenIssuer?: DeviceTokenIssuer;
  // Path to scripts/adminbot-openreview.py. Injected as a path rather than a built
  // workflow because the workflow needs the store this factory owns; absent in unit
  // setups, which leaves every /openreview route reporting 503 rather than half-working.
  notificationDraftScriptPath?: string;
  openReviewScriptPath?: string;
  openReviewPythonCommand?: string;
  // The paper OpenReview sync's source: the author-results snapshot written by
  // scripts/adminbot-openreview-results-cron.sh from OpenReview's API.
  openReviewResultsPath?: string;
  // Reads each member's location from their Slack profile. Injected from the repo-root
  // composition layer, which owns how Slack is reached; absent here means the map falls
  // back to roster locations for everyone.
  fetchSlackLocations?: (slackUserIds: string[]) => Promise<ReadonlyMap<string, string>>;
  // Reads each member's IANA timezone from Slack, for the profile `timezone` field --
  // distinct from fetchSlackLocations, which resolves a human-readable place, not a zone id.
  fetchSlackTimezones?: (slackUserIds: string[]) => Promise<ReadonlyMap<string, string | null>>;
  // Counts each member's messages in the activity window, by reading the channels the lab tracks.
  fetchSlackMessageCounts?: (
    slackUserIds: string[],
    channelIds: string[],
  ) => Promise<ReadonlyMap<string, number>>;
  // Backfills `slack_user_id` for members the roster has never linked to Slack, by matching
  // roster email against the workspace directory.
  resolveSlackUserIdsByEmail?: (emails: string[]) => Promise<ReadonlyMap<string, string>>;
  // Complete future event inventory for the Sunday membership policy.
  // The RA List's rows and comments (routes/ra-list-intake.ts). Unset, those routes answer 503.
  raListGoogle?: RaListGoogle;
  readCalendarMembership?: CalendarMembershipReader;
  readCalendarAccess?: CalendarAccessReader;
  // Reads the lab calendar's recurring meetings for check-in links. Unset, links are set by hand.
  readCheckinCalendar?: CheckinCalendarReader;
  // Whether a public check-in address answers without a sign-in; tests pass their own.
  probeCheckinPage?: (url: string) => Promise<boolean>;
  // Complete human membership of the two active channels; unavailable reads fail closed.
  readActiveChannels?: ActiveChannelReader;
  // Every public channel's members and recent history, for the inactivity sweep; unset answers 503.
  readPublicChannels?: PublicChannelInactivityReader;
  // The whole Slack workspace (users.list) for the daily roster sync; unset answers 503.
  readSlackDirectory?: SlackDirectoryReader;
  // Slack Connect accounts (users.info), for the quarterly external photo sync; unset answers 503.
  readExternalSlackUsers?: ExternalSlackUserReader;
  // The mail AdminBot exchanged with a member (read-only gog search); unset answers 503.
  readMailThreads?: MailThreadReader;
  // AdminBot's DM with one member (read-only Slack Web API); unset answers 503.
  readSlackConversation?: SlackConversationReader;
  // The reactions on one message AdminBot sent to a member (read-only); unset answers 503.
  readSlackReactions?: SlackReactionReader;
  // Reads a plain-language field update. Unset uses the local model (field-updates/parse.ts).
  parseFieldUpdate?: FieldUpdateParser;
  // Slack user IDs an admin has marked as placeholder/test accounts (ADMINBOT_SLACK_PLACEHOLDER_USER_IDS).
  slackPlaceholderUserIds?: ReadonlySet<string>;
  // Every open public channel name in the workspace, for the project form's "this channel already
  // exists" check. Injected like the Slack reads above: reaching Slack is a composition-layer
  // concern, and left unset the route answers 503 so the form can say the check is unavailable
  // rather than quietly passing an alias nobody verified.
  fetchSlackChannelNames?: () => Promise<string[]>;
  // Whether named channels are open, archived or not visible to the bot, and whether it is in
  // them (read-only, maintainers only); unset answers 503.
  checkSlackChannels?: (names: string[]) => Promise<SlackChannelCheck[]>;
  // Coarsely geolocates a login's source IP so the roster can show where an account last signed
  // in from. Injected because reaching a public geolocation API is a composition-layer concern,
  // same as the Slack reads above. Left unset, the login path simply skips the stamp — and when
  // IPINFO_TOKEN is configured, createIpinfoGeolocator supplies the default.
  //
  // Country/continent only, and deliberately never written to `location`, which is self-reported.
  geolocateIp?: (
    ip: string,
  ) => Promise<
    | { country?: string; continent?: string; city?: string; region?: string; timezone?: string }
    | undefined
  >;
  // Periodic sweep cadence for Slack channel naming enforcement. Disabled when unset.
  slackChannelNamingSweepIntervalMs?: number;
  // Hourly in the host: retries meetup intros held for quiet hours. Disabled when unset.
  meetupSweepIntervalMs?: number;
  // Every minute in the host: runs the due delivery retries (kernel/deliveries.ts). Disabled when
  // unset.
  deliveryRetryIntervalMs?: number;
  // How often the Membership grid and call queue re-read their sheet behind the page (the host
  // sets it). Disabled when unset.
  sheetViewWarmIntervalMs?: number;
  // How often the host checks whether the daily CV sweep is due (hourly in the host); the sweep
  // itself runs at most once per 24 hours. Disabled when unset.
  cvSweepCheckIntervalMs?: number;
  // How often check-in links are made to match the lab calendar (hourly in the host). Disabled when
  // unset.
  checkinCalendarIntervalMs?: number;
  // How often the location sheet sync runs (hourly in the host). Disabled when unset.
  locationSheetSyncIntervalMs?: number;
  reviewSlackProfilePhoto?: NonNullable<AdminBotServiceOptions["reviewSlackProfilePhoto"]>;
  polishSlackProfilePhoto?: NonNullable<AdminBotServiceOptions["polishSlackProfilePhoto"]>;
};
