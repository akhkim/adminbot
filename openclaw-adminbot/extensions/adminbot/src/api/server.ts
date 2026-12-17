import { randomBytes, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createArxivProbe } from "../connectors/arxiv.js";
import { probeCheckinPage } from "../connectors/checkin-page-probe.js";
import { createOllamaEmbedder } from "../connectors/embeddings.js";
import { appendGogSheetRows, readGogSheetRows } from "../connectors/gog.js";
import { selectIpGeolocator } from "../connectors/ip-geolocation.js";
import {
  createOpenReviewForumProbe,
  createOpenReviewNotesReader,
} from "../connectors/openreview-notes.js";
import { acceptedVenueByTitle } from "../connectors/papermentor-checks/accepted-papers.js";
import { paperMentorUploadReviewerFromEnv } from "../connectors/papermentor-uploads.js";
import {
  createGptZeroBibliographyScanner,
  createPublicOpenReviewPdfReader,
} from "../connectors/reference-scan.js";
import { createGeoNamesGeocoder, GEONAMES_ATTRIBUTION } from "../connectors/reverse-geocode.js";
import { createInterviewChannelProvisioner } from "../connectors/slack-interview.js";
import {
  createLinkedInDraftRunner,
  createXDraftRunner,
  readArxivPdfBase64,
} from "../connectors/social-draft.js";
import type { AdminBotStoredProposal } from "../contracts/actions.js";
import { resolveAdminBotControlUiUrl } from "../contracts/control-ui.js";
import { maintenancePhase } from "../contracts/maintenance.js";
import { missingMandatoryProfileFields } from "../contracts/profile-completion.js";
import { createDeliveryVerifier } from "../kernel/deliveries.js";
import { createLlmLoadRouter, parseLlmNodes } from "../kernel/llm-router.js";
import { runWithPractice } from "../kernel/practice-mode.js";
import { ReferenceScans } from "../kernel/reference-scans.js";
import {
  AdminBotMemoryStore,
  AdminBotService,
  type AdminBotActionExecutor,
  type AdminBotExecutorOutcome,
  type AdminBotServiceOptions,
  type AdminBotServiceStore,
} from "../kernel/service.js";
import { createMemoryApiUsageLog } from "../persistence/api-usage.js";
import { createCollaboratorChatRequestStore } from "../persistence/collaborator-chat-requests.js";
import { createMemoryErrorLog } from "../persistence/error-log.js";
import { createMemoryFailedRequestLedger } from "../persistence/failed-requests.js";
import { createMemberDraftStore } from "../persistence/member-drafts.js";
import { AdminBotSqliteStore, createAdminBotSqliteService } from "../persistence/sqlite.js";
import { createAdminBotPrivacyBroker } from "../privacy/broker.js";
import { createLocalChat } from "../privacy/local-chat.js";
import { createAdminBotSensitiveInfoDocument } from "../privacy/sensitive-info-doc.js";
import { createEventDraftRunner } from "../workflows/calendar/event-draft.js";
import {
  calendarMonthWindow,
  createCachedCalendarEventsReader,
  createCalendarEventsReader,
} from "../workflows/calendar/events.js";
import { resolveLabCalendar } from "../workflows/calendar/lab-calendar.js";
import { DEADLINE_VENUES } from "../workflows/deadlines/generated/dataset.js";
import { readDeadlineDataset } from "../workflows/deadlines/runtime-dataset.js";
import { createAccountApprovedEmailRunner } from "../workflows/identity/account-approved-email.js";
import { runWithApiToken } from "../workflows/identity/api-token-context.js";
import { AdminBotApiTokenService } from "../workflows/identity/api-tokens.js";
import { AdminBotAuthService } from "../workflows/identity/auth.js";
import {
  bootstrapMaintainers,
  parseBootstrapMaintainerIds,
} from "../workflows/identity/maintainer-bootstrap.js";
import { createPasswordResetEmailRunner } from "../workflows/identity/password-reset-email.js";
import { createCalendarInviteRunner } from "../workflows/onboarding/calendar-invite.js";
import { createDcsRosterSheetRecorder } from "../workflows/onboarding/dcs-roster-sheet.js";
import { createDriveWorkspaceProvisioner } from "../workflows/onboarding/drive-workspace.js";
import {
  createAdminBotOnboardingSender,
  createSlackConnectOnboardingInviter,
  type AdminBotOnboardingSender,
} from "../workflows/onboarding/guide-sender.js";
import { createImportColumnMapper } from "../workflows/papers/import-columns.js";
import { createPublicationMailingRunner } from "../workflows/papers/mailing-list-email.js";
import type { OpenReviewPaperSyncSourceDeps } from "../workflows/papers/openreview-paper-sync-sources.js";
import { createAdminBotOpenReviewWorkflow } from "../workflows/papers/openreview-workflow.js";
import { parseOutreachConfig } from "../workflows/papers/paper-outreach.js";
import { createLocalWorkshopMatcher } from "../workflows/papers/workshop-match-llm.js";
import { createAcceptanceSheet } from "./acceptance-sheet.js";
import { defaultCallSheet } from "./call-sheet-config.js";
import { MEETING_CHECKIN_PREFIX } from "./meeting-checkin-page.js";
import { CHECKIN_SESSION_COOKIE, createMeetingCheckinSignin } from "./meeting-checkin-signin.js";
import { memberSheetSource, resolveMemberSheetConfig } from "./member-sheet-config.js";
import { createNotificationDraftHandler } from "./notification-drafts.js";
import {
  warnIfLabCalendarUnconfigured,
  type SlackConnectOnboardingInviter,
  type LabCalendarGrant,
  type DcsRosterSheetWriter,
  executorWithOnboardingGuide,
} from "./onboarding-provisioning.js";
import {
  createPaperMentorReferenceCheck,
  createPdfReferenceCheckHandler,
  type PdfReferenceCheckAudit,
} from "./pdf-reference-check.js";
import { isBlockedByProfile, isOwnProfileCompletion } from "./profile-gate.js";
import { isAnonymousRoute, createAnonymousRateLimiter } from "./routes/anonymous.js";
import { handleAuthRoute } from "./routes/auth.js";
import type {
  AdminBotMemberSheetSource,
  AdminBotPrincipal,
  AdminBotRouteContext,
} from "./routes/context.js";
import type { AdminBotMockServiceOptions } from "./routes/context.js";
import { runCvDailySweep } from "./routes/directory.js";
import { recordServerRouteError } from "./routes/error-log.js";
import { AUTHENTICATED_ROUTES } from "./routes/index.js";
import { runLocationSheetSync } from "./routes/location-sheet.js";
import { readGroupMeetingInvite } from "./routes/meetings.js";
import { memberEnrollmentContext } from "./routes/onboarding.js";
import { DEFAULT_ALLOWED_ORIGINS, applyCors, parseOrigins, remoteIp } from "./routes/origin.js";
import { practiceActorFor, refusePracticeWrite } from "./routes/practice.js";
import { createOpenReviewCitationWatch, createIclrIntegrityWatch } from "./routes/reviews.js";
import { dispatchRoute } from "./routes/router.js";
import {
  ApiTokenRateLimitedError,
  authorizePersonalTokenRequest,
  cookieToken,
  requestIsSecure,
  resolvePrincipal,
} from "./routes/session.js";
import { trackApiUsage } from "./routes/usage.js";
import { previewCallSheetPush } from "./server.call-sheet.js";
import { PayloadTooLargeError, sendJson } from "./server.http.js";
import { createMeetingCheckinLimiter, serveMeetingCheckin } from "./server.meeting-checkin.js";
import { executeMemberEnrollment } from "./server.member-onboarding.js";
import { readMemberSheet } from "./server.member-sheet.js";
import {
  handlePaperMentorAffiliations,
  PAPERMENTOR_AFFILIATIONS_PATH,
} from "./server.papermentor-affiliations.js";
import {
  createPublicDeadlineLimiter,
  handlePublicDeadlineProposal,
} from "./server.public-deadline-proposals.js";
import { servePublicRoute } from "./server.public.js";
import { executeRaListProposal } from "./server.ra-list-intake.js";
import { createSheetPageReads } from "./sheet-page-reads.js";

const CHECKIN_CALENDAR_FIRST_MS = 60 * 1000;
// Long enough that a deploy's restart has settled before CVs start downloading.
const CV_SWEEP_FIRST_CHECK_MS = 2 * 60 * 1000;

// Proposal types whose execution can change the Membership grid or the call queue.
const SHEET_PROPOSAL_TYPE =
  /^(?:sheet\.|acceptance_sheet\.|dcs_roster\.|paper_integrity\.sheet|lab_member|roster_sync\.|logistics|calendar\.|meeting)/u;

export type { AdminBotCvDigestPublisher } from "./routes/context.js";
export type { AdminBotMemberSheetSource } from "./routes/context.js";
export type { DeviceTokenIssuance } from "./routes/context.js";
export type { DeviceTokenIssuer } from "./routes/context.js";
export type { DevicePairingApproval } from "./routes/context.js";
export type { DevicePairingApprover } from "./routes/context.js";
export type { AdminBotMockServiceOptions } from "./routes/context.js";

/**
 * The lab's own roster, which is the sheet this deployment exists to administer.
 *
 * The defaults, the URL/gid parsing and the gid-to-title resolution live in
 * `member-sheet-config.ts`; this stays a thin seam so `createAdminBotServer` has one call to make.
 */
export function defaultMemberSheet(env: NodeJS.ProcessEnv): AdminBotMemberSheetSource {
  return memberSheetSource(resolveMemberSheetConfig(env));
}

export function createAdminBotMockService(options: AdminBotMockServiceOptions = {}) {
  warnIfLabCalendarUnconfigured(options.calendarInviteRunner);
  // Where this server listens, once it does: the check-in probe asks it directly when Cloudflare
  // answers the public address with a bot challenge (connectors/checkin-page-probe.ts).
  let localOrigin: string | undefined;
  const probeCheckinPageHere = (url: string) => probeCheckinPage(url, fetch, localOrigin);
  let store: AdminBotServiceStore;
  let service: AdminBotService;
  let closeDurable: () => void = () => {};
  // Late-bound on purpose. The onboarding sender is built further down because it reads settings
  // off `service`, and the executor has to be handed to `service` before that. A holder resolved
  // at execute time is what lets one arm of the executor reach forward to it without either
  // construction having to move.
  let referenceScans: ReferenceScans;
  let onboardingSenderRef: AdminBotOnboardingSender | undefined;
  // The two arms onboarding added, bound further down for the same reason as the sender.
  const onboardingArms: {
    labCalendar?: LabCalendarGrant;
    slackConnect?: SlackConnectOnboardingInviter;
    enroll?: (proposal: AdminBotStoredProposal) => Promise<AdminBotExecutorOutcome>;
    dcsRoster?: DcsRosterSheetWriter;
  } = {};
  // Onboarding and offboarding requested from the RA List or the CLI (server.ra-list-intake.ts),
  // bound last like `enroll` because the run needs the route context.
  const raListArm: {
    run?: (proposal: AdminBotStoredProposal) => Promise<AdminBotExecutorOutcome>;
  } = {};
  const withRaList = (executor: AdminBotActionExecutor): AdminBotActionExecutor => ({
    execute(proposal) {
      if (proposal.type !== "lab_member.intake" && proposal.type !== "lab_member.offboard") {
        return executor.execute(proposal);
      }
      return raListArm.run
        ? raListArm.run(proposal)
        : Promise.resolve({ handled: false, reason: "RA List intake is not wired" });
    },
  });
  const withOnboarding = (executor: AdminBotActionExecutor | undefined) =>
    executorWithOnboardingGuide(
      () => service,
      executor,
      () => onboardingSenderRef,
      () => onboardingArms.labCalendar,
      () => onboardingArms.slackConnect,
      () => onboardingArms.enroll,
      () => onboardingArms.dcsRoster,
      (proposal) => {
        // A distinct, permanent effect key. Unlike the outer execution lease this never expires
        // or releases on exception: a timeout may mean the provider already accepted the mail.
        const key = `onboarding-email:${proposal.id}`;
        if (!store.claimExecution(key, proposal.id, new Date().toISOString(), "")) {
          throw new Error(
            "This onboarding email was already attempted. Delivery is unknown or recorded; reconcile provider receipts before any resend. Do not retry this action.",
          );
        }
        store.recordAudit({
          id: `aud_${randomUUID()}`,
          timestamp: new Date().toISOString(),
          type: "onboarding.email_attempted",
          actor: proposal.approvals.at(-1)?.approver_id ?? "adminbot",
          details: {
            action_id: proposal.id,
            outcome: "unknown",
            reason:
              "Mail attempt claimed before provider call; reconcile if execution does not finish.",
          },
        });
      },
    );
  // GeoNames for the "Use my precise location" control. Built before the service, which owns the
  // only code that sees a position; the route context gets its credit for the map.
  const geonamesDir = trimmedEnv(options.geonamesDir ?? process.env.ADMINBOT_GEONAMES_DIR);
  const reverseGeocoder = geonamesDir ? createGeoNamesGeocoder(geonamesDir) : undefined;
  const baseOptions: AdminBotServiceOptions = {
    ...serviceOptions(options),
    ...(reverseGeocoder ? { reverseGeocoder } : {}),
  };
  // The reader shells out to `gog`, so it is built unconditionally but only ever runs when the
  // Calendar tab asks. It is cached because the Calendar tab and the meetings page read it on every
  // load; it is built here, before the service, because the executor below is what forgets it.
  // The two spreadsheet page views. Dropped after every executed proposal below: each sheet write
  // is one, so an approval from Pending Actions shows on the next view as a direct save does.
  const sheetPageReads = createSheetPageReads();
  const calendarEvents = createCachedCalendarEventsReader(
    options.calendarEventsReader ?? createCalendarEventsReader(),
  );
  const wiredOptions: AdminBotServiceOptions = {
    ...baseOptions,
    // The arm is installed whether or not a connector was injected: `onboarding.send_guide` is
    // executed in-process by the sender, not by the CLI connector, so a deployment with no
    // executor at all still executes this one.
    executor: {
      async execute(proposal) {
        try {
          return await referenceScans
            .executor(withRaList(withOnboarding(baseOptions.executor)))
            .execute(proposal);
        } finally {
          // Every calendar write, from whichever route or sweep proposed it, is executed here, so
          // this is the one place a kept calendar read can be dropped for all of them. A failed
          // execute is included: Google may have accepted the change before the CLI gave up.
          if (proposal.type.startsWith("calendar.")) {
            calendarEvents.invalidate();
          }
          // Only proposals that can touch the spreadsheets or the call queue drop the sheet views;
          // a nudge or an email approval used to force the next viewer onto a seconds-long read.
          // Anything this misses is still picked up by the 50 s warm read.
          if (SHEET_PROPOSAL_TYPE.test(proposal.type)) {
            sheetPageReads.invalidate();
          }
        }
      },
    },
  };
  if (options.databasePath) {
    const durable = createAdminBotSqliteService({
      databasePath: options.databasePath,
      ...wiredOptions,
    });
    store = durable.store;
    service = durable.service;
    closeDurable = durable.close;
  } else {
    store = new AdminBotMemoryStore();
    service = new AdminBotService(store, wiredOptions);
  }
  // A lab with no maintainer has nobody who can grant the role, so the host's allowlist fills it.
  // The stores here are synchronous, so this settles in microtasks, before any request is read.
  void bootstrapMaintainers(
    store,
    options.bootstrapMaintainerIds ??
      parseBootstrapMaintainerIds(process.env.ADMINBOT_BOOTSTRAP_MAINTAINERS),
  )
    .then((result) => {
      if (result.status === "maintainer_exists") {
        return;
      }
      if (result.status === "bootstrapped") {
        console.info("adminbot: promoted to maintainer:", result.promoted.join(", "));
      }
      if (result.skipped.length > 0) {
        console.warn(
          "adminbot: maintainer bootstrap skipped:",
          result.skipped.map((skip) => `${skip.id} (${skip.reason})`).join(", "),
        );
      }
    })
    .catch((error: unknown) => {
      console.error("adminbot: maintainer bootstrap failed", error);
    });
  const memberDrafts =
    store instanceof AdminBotSqliteStore ? store.memberDraftStore() : createMemberDraftStore();
  const failedRequestLedger =
    options.failedRequestLedger ??
    (store instanceof AdminBotSqliteStore
      ? store.failedRequestLedger()
      : createMemoryFailedRequestLedger());
  const errorLog =
    options.errorLog ??
    (store instanceof AdminBotSqliteStore ? store.errorLog() : createMemoryErrorLog());
  const apiUsage =
    options.apiUsage ??
    (store instanceof AdminBotSqliteStore ? store.apiUsageLog() : createMemoryApiUsageLog());
  const llmRouter =
    options.llmRouter ??
    createLlmLoadRouter({
      maxLocal: envInteger("ADMINBOT_LLM_MAX_LOCAL", 8),
      maxPublic: envInteger("ADMINBOT_LLM_MAX_PUBLIC", 100),
      nodes: parseLlmNodes(process.env.ADMINBOT_LLM_NODES),
    });
  const referenceDependencies = options.referenceScanDependencies ?? {
    readPdf: createPublicOpenReviewPdfReader(),
    scanPdf: createGptZeroBibliographyScanner(),
  };
  referenceScans = new ReferenceScans(store, service, referenceDependencies);
  const auditReferenceCheck = ({ actor, ...details }: PdfReferenceCheckAudit) =>
    store.recordAudit({
      id: `aud_${randomUUID()}`,
      timestamp: new Date().toISOString(),
      type: "reference_check.pdf_checked",
      actor,
      details,
    });
  const checkUploadedPdf = createPdfReferenceCheckHandler(
    options.pdfReferenceChecker,
    referenceDependencies.scanPdf,
    auditReferenceCheck,
  );
  const openReviewCitationWatch = createOpenReviewCitationWatch(options, store, service);
  const iclrIntegrityWatch = createIclrIntegrityWatch(options, store, service);
  // No default: a loopback URL is only reachable by a browser on this host, so guessing one and
  // handing it to a remote member replaced their working gateway URL with a dead one. Left unset,
  // the client keeps the URL it already connects with.
  const gatewayUrl = trimmedEnv(options.gatewayUrl ?? process.env.ADMINBOT_GATEWAY_WS_URL);
  const serviceToken = trimmedEnv(options.serviceToken ?? process.env.ADMINBOT_SERVICE_TOKEN);
  const paperMentorToken = trimmedEnv(
    options.paperMentorToken ?? process.env.ADMINBOT_PAPERMENTOR_TOKEN,
  );
  const ipinfoToken = trimmedEnv(options.ipinfoToken ?? process.env.IPINFO_TOKEN);
  const geoipMmdbPath = trimmedEnv(options.geoipMmdbPath ?? process.env.ADMINBOT_GEOIP_MMDB_PATH);
  const ipGeolocation = selectIpGeolocator({ mmdbPath: geoipMmdbPath, ipinfoToken });
  // Built here rather than injected from the launcher, like the geolocator above: both are pure
  // functions of the environment, and the composition root has nothing to add to either.
  const venuePapersReader = options.venuePapersReader ?? createOpenReviewNotesReader();
  const acceptanceSheet = options.acceptanceSheet ?? createAcceptanceSheet();
  const paperMentorUploadReviewer =
    options.paperMentorUploadReviewer ??
    paperMentorUploadReviewerFromEnv(process.env, {
      checkReferences: createPaperMentorReferenceCheck({ audit: auditReferenceCheck }),
      // Read per review (a background job, not a page load), so a decision recorded today counts.
      labChecks: () => ({ acceptedVenueFor: acceptedVenueByTitle(store.listPapers()) }),
    });
  const embedder = options.embedder ?? createOllamaEmbedder();
  const embeddingModel =
    options.embeddingModel ?? process.env.ADMINBOT_EMBED_MODEL?.trim() ?? "embeddinggemma:latest";
  const allowedOrigins = new Set(
    options.allowedOrigins ??
      parseOrigins(process.env.ADMINBOT_ALLOWED_ORIGINS) ??
      DEFAULT_ALLOWED_ORIGINS,
  );
  const calendarInviteRunner = options.calendarInviteRunner ?? createCalendarInviteRunner();
  onboardingArms.labCalendar = {
    invite: calendarInviteRunner,
    recordAudit: (event) =>
      store.recordAudit({
        id: `aud_${randomUUID()}`,
        timestamp: new Date().toISOString(),
        ...event,
      }),
  };
  const auth = new AdminBotAuthService({
    store,
    // Prepare the governed profile without writing; approval commits the member, credential, and
    // decision together before the profile hooks run.
    prepareMember: (input) => {
      const result = service.prepareLabMember(input);
      if (!result.ok) {
        throw new Error(result.error.message);
      }
      return result.payload;
    },
    afterMemberCreated: (member) => service.afterMemberCreated(member),
    // A sign-in that resolved to a city may make an event or city intro possible. Serialized and
    // idempotent inside the service, so a burst of sign-ins sends nothing twice.
    afterLoginLocated: (memberId) => void service.onLoginLocated(memberId).catch(() => {}),
    // Warned about at startup rather than left to fail per approval. See adminbotLabCalendarWarning
    // below: the runner is still installed when unconfigured, because a failure that is audited is
    // better than a side effect that is silently skipped.
    inviteToLabCalendar: calendarInviteRunner,
    sendAccountApprovedEmail:
      options.accountApprovedEmailRunner ?? createAccountApprovedEmailRunner(),
    sendPasswordResetEmail: options.passwordResetEmailRunner ?? createPasswordResetEmailRunner(),
    ...(gatewayUrl ? { gatewayUrl } : {}),
    // An explicitly injected geolocator wins (tests inject their own); otherwise the local city
    // database when ADMINBOT_GEOIP_MMDB_PATH is set, then IPinfo when IPINFO_TOKEN is. With
    // neither, the option stays unset and the login path simply skips the stamp.
    ...(options.geolocateIp
      ? { geolocateIp: options.geolocateIp }
      : ipGeolocation.geolocate
        ? { geolocateIp: ipGeolocation.geolocate }
        : {}),
  });
  // Personal API tokens for scripts and agents (docs/adminbot/api-tokens.md). Same store and the
  // same geolocator as sign-in, so a token's "last used from" reads like a session's.
  const apiTokens = new AdminBotApiTokenService({
    store,
    levels: process.env.ADMINBOT_API_TOKEN_LEVELS,
    controlUiUrl: resolveAdminBotControlUiUrl(process.env),
    ...(options.geolocateIp
      ? { geolocateIp: options.geolocateIp }
      : ipGeolocation.geolocate
        ? { geolocateIp: ipGeolocation.geolocate }
        : {}),
  });
  // The roster the Membership grid reads. Built from configuration rather than assumed: a
  // deployment that has not named a spreadsheet has no grid at all, which is a clearer answer
  // than a tab that fails at the CLI when somebody opens it.
  const memberSheet = options.memberSheet ?? defaultMemberSheet(process.env);
  // The call queue's own tab in the same workbook. Separate from `memberSheet` because a
  // deployment can point the two at different files, and because the roster's tab title is not
  // this one's.
  const callSheet = options.callSheet ?? defaultCallSheet(process.env);
  // Whether a submitted meeting request proposes its own row. On unless a deployment turns it off,
  // because a queue nobody pushes is the state this replaced -- but it is a switch rather than a
  // constant: it checks a link over the network and reads the workbook on somebody's form submit,
  // and a deployment (or a route test) has to be able to say no to that.
  const autoQueueMeetingRequests =
    options.autoQueueMeetingRequests ?? process.env.ADMINBOT_CALL_SHEET_AUTO_QUEUE !== "0";
  // The DCS roster sheet a role change files a row on: whenever somebody becomes a full member or
  // a major coauthor (`dcs_roster.add_row`). Unset leaves it unconfigured, which every such save
  // reports; there is no default, because the arm appends through gog and a dev box or a test run
  // must not reach the department's real sheet by omission.
  const dcsRosterSheetId = (
    options.dcsRosterSheet?.spreadsheetId ??
    options.dcsRosterSheetId ??
    process.env.ADMINBOT_DCS_ROSTER_SHEET_ID ??
    ""
  ).trim();
  const dcsRosterSheet = dcsRosterSheetId
    ? (options.dcsRosterSheet ?? {
        spreadsheetId: dcsRosterSheetId,
        read: (spreadsheetId: string) => readGogSheetRows(spreadsheetId),
        append: (spreadsheetId: string, rows: string[][]) =>
          appendGogSheetRows(spreadsheetId, rows),
      })
    : undefined;
  // The department's taken login names, read live from apps0's /etc/passwd right before a row is
  // written. Both filing paths below refuse to pick a new username without it.
  const dcsDepartmentUsernames = options.dcsDepartmentUsernames;
  if (dcsRosterSheet) {
    onboardingArms.dcsRoster = {
      read: dcsRosterSheet.read,
      append: dcsRosterSheet.append,
      ...(dcsDepartmentUsernames ? { departmentUsernames: dcsDepartmentUsernames } : {}),
      rosterUsernames: () => {
        const roster = service.listLabMembers();
        return roster.ok
          ? roster.payload.members
              .map((entry) => entry.dcs_username?.trim())
              .filter((entry): entry is string => Boolean(entry))
          : [];
      },
      recordAudit: (event) =>
        store.recordAudit({
          id: `aud_${randomUUID()}`,
          timestamp: new Date().toISOString(),
          ...event,
        }),
    };
  }
  // Files a new full member's row on the sheet the department's sysadmin acts on, and hands back
  // the credentials it wrote so the sender can mail them -- now only when a send asks for it with
  // `add_dcs_roster_row: true`; the role-change row above is the default filing. Undefined when no
  // spreadsheet is configured, which the sender reports rather than silently skipping.
  //
  // The roster lookup is wired here rather than inside the workflow for the same reason
  // portalLoginEmail is: the extension owns no store, and the row needs the member's id, career
  // stage, UofT affiliation and granted compute access, none of which the send request carries.
  const dcsRosterRecorder =
    options.dcsRosterRecorder ??
    createDcsRosterSheetRecorder({
      spreadsheetId: options.dcsRosterSheetId ?? process.env.ADMINBOT_DCS_ROSTER_SHEET_ID ?? "",
      readRows: (spreadsheetId) => readGogSheetRows(spreadsheetId),
      appendRows: (spreadsheetId, rows) => appendGogSheetRows(spreadsheetId, rows),
      lookupMember: (email) => {
        const wanted = email.trim().toLowerCase();
        const roster = service.listLabMembers();
        if (!wanted || !roster.ok) {
          return undefined;
        }
        return roster.payload.members.find((entry) =>
          [entry.email, entry.correspondence_email, entry.calendar_email]
            .filter((address): address is string => Boolean(address))
            .some((address) => address.trim().toLowerCase() === wanted),
        );
      },
      // Usernames the roster knows about but the sheet may not carry yet: everyone minted before
      // this sheet existed. Without them the first few rows would propose names already in use.
      rosterUsernames: () => {
        const roster = service.listLabMembers();
        return roster.ok
          ? roster.payload.members
              .map((entry) => entry.dcs_username?.trim())
              .filter((entry): entry is string => Boolean(entry))
          : [];
      },
      ...(dcsDepartmentUsernames ? { departmentUsernames: dcsDepartmentUsernames } : {}),
    });
  const onboardingSender =
    options.onboardingSender ??
    createAdminBotOnboardingSender({
      provisionInterviewChannel: createInterviewChannelProvisioner(),
      provisionDriveWorkspace: createDriveWorkspaceProvisioner(),
      ...(dcsRosterRecorder ? { addDcsRosterRow: dcsRosterRecorder } : {}),
      // The number lives in settings, never in the repo (see AGENTS.md: no real phone numbers).
      headProfessorWhatsapp: () => {
        const settings = service.getSettings();
        return settings.ok ? settings.payload.head_professor_whatsapp : undefined;
      },
      ...(options.inviteToSlackConnect
        ? { inviteToSlackConnect: options.inviteToSlackConnect }
        : {}),
      // Which address the reader's portal account is under. The guide goes to the address they
      // read; the account is under the governed one on their roster row, and for anyone with a CS
      // address those are different. Matched on every address the roster holds for them, because
      // the guide is addressed to whichever one the composer picked.
      portalLoginEmail: (recipientEmail: string) => {
        const wanted = recipientEmail.trim().toLowerCase();
        if (!wanted) {
          return undefined;
        }
        const roster = service.listLabMembers();
        if (!roster.ok) {
          return undefined;
        }
        const member = roster.payload.members.find((entry) =>
          [entry.email, entry.correspondence_email, entry.calendar_email]
            .filter((address): address is string => Boolean(address))
            .some((address) => address.trim().toLowerCase() === wanted),
        );
        return member?.email?.trim() || undefined;
      },
      // Remembers each minted invite so a re-send hands out the same link rather than a second
      // invitation. The service owns the store, so the cache is wired here rather than reaching
      // into persistence from the sender.
      slackConnectInviteCache: {
        get: (email, channelId) => service.getSlackConnectInvite(email, channelId),
        save: (invite) => service.saveSlackConnectInvite(invite),
      },
    });
  // Close the late binding opened above: from here, an approved `onboarding.send_guide` executes
  // through exactly the sender the Onboarding tab uses.
  onboardingSenderRef = onboardingSender;
  onboardingArms.slackConnect = createSlackConnectOnboardingInviter({
    ...(options.inviteToSlackConnect ? { inviteToSlackConnect: options.inviteToSlackConnect } : {}),
    slackConnectInviteCache: {
      get: (email, channelId) => service.getSlackConnectInvite(email, channelId),
      save: (invite) => service.saveSlackConnectInvite(invite),
    },
  });
  const sensitiveInfo =
    options.sensitiveInfoDocument ??
    createAdminBotSensitiveInfoDocument({
      filePath: options.sensitiveInfoPath,
    });
  const privacyBroker =
    options.privacyBroker ??
    createAdminBotPrivacyBroker(undefined, {
      sensitiveTermsProvider: () => sensitiveInfo.listSensitiveTerms(),
      llmRouter,
    });
  let activeEmailAutomation: Promise<unknown> | undefined;
  const emailAutomationRunner = options.emailAutomationRunner;
  const runEmailAutomation = emailAutomationRunner
    ? () => {
        activeEmailAutomation ??= emailAutomationRunner().finally(() => {
          activeEmailAutomation = undefined;
        });
        return activeEmailAutomation;
      }
    : undefined;
  const openReviewWorkflow = options.openReviewScriptPath
    ? createAdminBotOpenReviewWorkflow({
        scriptPath: options.openReviewScriptPath,
        ...(options.openReviewPythonCommand
          ? { pythonCommand: options.openReviewPythonCommand }
          : {}),
        service,
        store,
      })
    : undefined;
  const openReviewPaperSources: OpenReviewPaperSyncSourceDeps = {
    ...(options.openReviewResultsPath ? { snapshotPath: options.openReviewResultsPath } : {}),
  };
  const ctx: AdminBotRouteContext = {
    sheetPageReads,
    openReviewPaperSources,
    notificationDrafts: createNotificationDraftHandler(
      options.notificationDraftScriptPath,
      () => store.listLabMembers(),
      () =>
        store.listPapers().map((paper) => ({
          title: paper.title,
          submission_url: paper.artifacts?.submission_url,
          arxiv_url: paper.artifacts?.arxiv_url,
        })),
    ),
    reimbursementSigningKey: randomBytes(32),
    service,
    store,
    memberDrafts,
    collaboratorChats:
      store.collaboratorChatRequestStore?.() ?? createCollaboratorChatRequestStore(),
    auth,
    apiTokens,
    privacyBroker,
    localChat: options.localChat ?? createLocalChat(),
    sensitiveInfo,
    referenceScans,
    checkUploadedPdf,
    // GPTZero is offered only where it is configured; the page used to show it regardless.
    referenceCheckers: referenceDependencies.scanPdf
      ? ["references-validation", "gptzero"]
      : ["references-validation"],
    ...(openReviewCitationWatch ? { openReviewCitationWatch } : {}),
    ...(iclrIntegrityWatch ? { iclrIntegrityWatch } : {}),
    onboardingSender,
    draftLinkedInPost: options.linkedInDraftRunner ?? createLinkedInDraftRunner(),
    draftXPost: options.xDraftRunner ?? createXDraftRunner(),
    readArxivPdfBase64: options.readArxivPdfBase64 ?? readArxivPdfBase64,
    ...(options.readDrivePdfBase64 ? { readDrivePdfBase64: options.readDrivePdfBase64 } : {}),
    ...(memberSheet ? { memberSheet } : {}),
    ...(dcsRosterSheet
      ? { dcsRoster: { spreadsheetId: dcsRosterSheet.spreadsheetId, read: dcsRosterSheet.read } }
      : {}),
    ...(callSheet ? { callSheet } : {}),
    autoQueueMeetingRequests,
    ...(runEmailAutomation ? { runEmailAutomation } : {}),
    ...(options.reimbursementWorkflow
      ? { reimbursementWorkflow: options.reimbursementWorkflow }
      : {}),
    ...(serviceToken ? { serviceToken } : {}),
    ...(paperMentorToken ? { paperMentorToken } : {}),
    ...(options.devicePairingApprover
      ? { devicePairingApprover: options.devicePairingApprover }
      : {}),
    ...(options.deviceTokenIssuer ? { deviceTokenIssuer: options.deviceTokenIssuer } : {}),
    ...(openReviewWorkflow ? { openReviewWorkflow } : {}),
    ...(options.fetchSlackLocations ? { fetchSlackLocations: options.fetchSlackLocations } : {}),
    ...(ipGeolocation.attribution ? { ipGeolocationAttribution: ipGeolocation.attribution } : {}),
    ipGeolocationProvider: ipGeolocation.provider,
    ...(reverseGeocoder ? { placeAttribution: GEONAMES_ATTRIBUTION } : {}),
    ...(options.cvScanDeps ? { cvScanDeps: options.cvScanDeps } : {}),
    ...(options.cvDigestPublisher ? { cvDigestPublisher: options.cvDigestPublisher } : {}),
    ...(options.locationSheetSync ? { locationSheetSync: options.locationSheetSync } : {}),
    publicationMailingRunner: options.publicationMailingRunner ?? createPublicationMailingRunner(),
    outreachConfig:
      options.outreachConfig ?? parseOutreachConfig(process.env.ADMINBOT_OUTREACH_CONFIG),
    ...(acceptanceSheet ? { acceptanceSheet } : {}),
    ...(paperMentorUploadReviewer ? { paperMentorUploadReviewer } : {}),
    ...(venuePapersReader ? { venuePapersReader } : {}),
    embedder,
    embeddingModel,
    workshopMatcher: options.workshopMatcher ?? createLocalWorkshopMatcher(),
    workshopNudgeNow: options.workshopNudgeNow ?? (() => new Date()),
    ...(options.fetchSlackTimezones ? { fetchSlackTimezones: options.fetchSlackTimezones } : {}),
    ...(options.fetchSlackMessageCounts
      ? { fetchSlackMessageCounts: options.fetchSlackMessageCounts }
      : {}),
    ...(options.resolveSlackUserIdsByEmail
      ? { resolveSlackUserIdsByEmail: options.resolveSlackUserIdsByEmail }
      : {}),
    ...(options.readCalendarAccess ? { readCalendarAccess: options.readCalendarAccess } : {}),
    ...(options.readCheckinCalendar ? { readCheckinCalendar: options.readCheckinCalendar } : {}),
    probeCheckinPage: options.probeCheckinPage ?? probeCheckinPageHere,
    ...(options.raListGoogle ? { raListGoogle: options.raListGoogle } : {}),
    ...(options.readCalendarMembership
      ? { readCalendarMembership: options.readCalendarMembership }
      : {}),
    ...(options.readActiveChannels ? { readActiveChannels: options.readActiveChannels } : {}),
    ...(options.readPublicChannels ? { readPublicChannels: options.readPublicChannels } : {}),
    ...(options.readSlackDirectory ? { readSlackDirectory: options.readSlackDirectory } : {}),
    ...(options.readMailThreads ? { readMailThreads: options.readMailThreads } : {}),
    ...(options.readSlackConversation
      ? { readSlackConversation: options.readSlackConversation }
      : {}),
    ...(options.readSlackReactions ? { readSlackReactions: options.readSlackReactions } : {}),
    ...(options.parseFieldUpdate ? { parseFieldUpdate: options.parseFieldUpdate } : {}),
    ...(options.slackPlaceholderUserIds
      ? { slackPlaceholderUserIds: options.slackPlaceholderUserIds }
      : {}),
    ...(options.fetchSlackChannelNames
      ? { fetchSlackChannelNames: options.fetchSlackChannelNames }
      : {}),
    // The cached reader built above. The drafter defaults to the same broker `adminbot_reason` uses.
    readCalendarEvents: calendarEvents.read,
    labCalendar: resolveLabCalendar(),
    inviteToLabCalendar: calendarInviteRunner,
    draftCalendarEvent:
      options.calendarEventDrafter ??
      createEventDraftRunner((request) => privacyBroker.handle(request)),
    // Loopback-only, like every model call here. Built unconditionally and only ever reached when
    // an import leaves a column the local pass could not place.
    importColumnMapper:
      options.importColumnMapper ??
      createImportColumnMapper({ fetchImpl: (input, init) => fetch(input, init) }),
    allowedOrigins,
    refusedOrigins: new Set<string>(),
    anonymousRateLimiter: createAnonymousRateLimiter(),
    publicDeadlineLimiter: createPublicDeadlineLimiter(),
    meetingCheckinLimiter: createMeetingCheckinLimiter(),
    meetingCheckinSignin: createMeetingCheckinSignin(
      options.now ? () => options.now!().getTime() : undefined,
    ),
    trustProxyHeaders:
      options.trustProxyHeaders ?? trimmedEnv(process.env.ADMINBOT_TRUST_PROXY) === "1",
    memberApproverIds:
      options.memberApproverIds ?? parseMemberApproverIds(process.env.ADMINBOT_MEMBER_APPROVER_IDS),
    piApproverIds:
      options.piApproverIds ?? parseMemberApproverIds(process.env.ADMINBOT_PI_APPROVER_IDS),
    llmRouter,
    failedRequestLedger,
    errorLog,
    apiUsage,
  };
  // Needs the route context -- the member sheet, the Monday meeting reader -- so it is bound last.
  onboardingArms.enroll = (proposal) =>
    executeMemberEnrollment(
      {
        ...memberEnrollmentContext(ctx),
        getMember: (memberId) => store.getLabMember(memberId),
        alreadyEnrolled: (memberId) =>
          store
            .listAuditEvents()
            .some(
              (event) =>
                event.type === "lab_member.member_type_applied" &&
                (event.details as { member_id?: unknown } | undefined)?.member_id === memberId,
            ),
      },
      proposal,
    );
  raListArm.run = (proposal) =>
    executeRaListProposal(
      { ctx, ...(ctx.raListGoogle ? { comments: ctx.raListGoogle.comments } : {}) },
      proposal,
    );
  const slackChannelNamingSweepIntervalMs = options.slackChannelNamingSweepIntervalMs;
  const slackChannelNamingSweepTimer =
    typeof slackChannelNamingSweepIntervalMs === "number" && slackChannelNamingSweepIntervalMs > 0
      ? setInterval(() => {
          void service.runSlackChannelNamingSweep("system:sweep");
        }, slackChannelNamingSweepIntervalMs)
      : undefined;
  slackChannelNamingSweepTimer?.unref();
  // Retries due meetup intros, which is how one held back for somebody's night goes out at their
  // morning. Disabled when unset, like the naming sweep.
  const meetupSweepIntervalMs = options.meetupSweepIntervalMs;
  const meetupSweepTimer =
    typeof meetupSweepIntervalMs === "number" && meetupSweepIntervalMs > 0
      ? setInterval(() => {
          void service.runMeetupSweep().catch(() => {});
        }, meetupSweepIntervalMs)
      : undefined;
  meetupSweepTimer?.unref();
  // Retries failed Slack and email sends on their backoff, on the server's own clock. A send whose
  // outcome was lost is looked up in Slack or the mailbox before anything goes out again. One pass
  // at a time: a pass can run several sends, each up to 60 s.
  const deliveryRetryIntervalMs = options.deliveryRetryIntervalMs;
  let deliveryRetryRunning = false;
  const deliveryRetryTimer =
    typeof deliveryRetryIntervalMs === "number" && deliveryRetryIntervalMs > 0
      ? setInterval(() => {
          if (deliveryRetryRunning) {
            return;
          }
          deliveryRetryRunning = true;
          void service
            .runDeliveryRetries({ verify: createDeliveryVerifier(ctx), limit: 5 })
            .catch((error: unknown) => console.error("adminbot delivery retry failed", error))
            .finally(() => {
              deliveryRetryRunning = false;
            });
        }, deliveryRetryIntervalMs)
      : undefined;
  deliveryRetryTimer?.unref();
  // Re-scans linked CVs once a day and refreshes the CV Updates doc when something new appeared.
  // Checked on this cadence; runCvDailySweep decides from the audit log whether a day has passed.
  const cvSweepCheckIntervalMs = options.cvSweepCheckIntervalMs;
  const cvSweepTimer =
    typeof cvSweepCheckIntervalMs === "number" && cvSweepCheckIntervalMs > 0
      ? setInterval(() => {
          void runCvDailySweep(ctx, service).catch(() => {});
        }, cvSweepCheckIntervalMs)
      : undefined;
  cvSweepTimer?.unref();
  // Also checked soon after start, not only an interval later. The host is redeployed more often
  // than hourly on a busy day, and a first check an hour out was reset by every restart, so the
  // sweep could go a whole day without ever running. runCvDailySweep is a no-op when not due.
  const cvSweepFirstCheck =
    typeof cvSweepCheckIntervalMs === "number" && cvSweepCheckIntervalMs > 0
      ? setTimeout(
          () => {
            void runCvDailySweep(ctx, service).catch(() => {});
          },
          Math.min(cvSweepCheckIntervalMs, CV_SWEEP_FIRST_CHECK_MS),
        )
      : undefined;
  cvSweepFirstCheck?.unref();
  // Keeps check-in links, and the invites that carry them, in step with the lab calendar. Soon after
  // start as well, for the reason the CV sweep is.
  const { readCheckinCalendar } = options;
  const checkinCalendarIntervalMs = options.checkinCalendarIntervalMs ?? 0;
  const syncCheckinCalendar = () => {
    if (readCheckinCalendar) {
      void service
        .syncMeetingCheckinCalendar(
          readCheckinCalendar,
          options.probeCheckinPage ?? probeCheckinPageHere,
        )
        .catch((error: unknown) => console.error("adminbot check-in calendar sync failed", error));
    }
  };
  const checkinCalendarOn = Boolean(readCheckinCalendar) && checkinCalendarIntervalMs > 0;
  const checkinCalendarTimer = checkinCalendarOn
    ? setInterval(syncCheckinCalendar, checkinCalendarIntervalMs)
    : undefined;
  checkinCalendarTimer?.unref();
  const checkinCalendarFirst = checkinCalendarOn
    ? setTimeout(
        syncCheckinCalendar,
        Math.min(checkinCalendarIntervalMs, CHECKIN_CALENDAR_FIRST_MS),
      )
    : undefined;
  checkinCalendarFirst?.unref();
  // Mirrors the configured member's location history into their private sheet. Each run appends
  // only rows whose id is missing, so running hourly, and once soon after every deploy, is safe.
  const locationSheetSyncIntervalMs = options.locationSheetSyncIntervalMs;
  const locationSheetSyncEnabled =
    typeof locationSheetSyncIntervalMs === "number" && locationSheetSyncIntervalMs > 0;
  const locationSheetTimer = locationSheetSyncEnabled
    ? setInterval(() => {
        void runLocationSheetSync(ctx).catch(() => {});
      }, locationSheetSyncIntervalMs)
    : undefined;
  locationSheetTimer?.unref();
  const locationSheetFirstCheck = locationSheetSyncEnabled
    ? setTimeout(
        () => {
          void runLocationSheetSync(ctx).catch(() => {});
        },
        Math.min(locationSheetSyncIntervalMs, CV_SWEEP_FIRST_CHECK_MS),
      )
    : undefined;
  locationSheetFirstCheck?.unref();
  // The Membership grid and the call queue read a Google sheet through gog, which takes seconds;
  // kept warm behind the page so no admin is the one who waits. Disabled when unset, like the
  // sweeps.
  const sheetViewWarmIntervalMs = options.sheetViewWarmIntervalMs;
  const stopSheetViewWarm =
    typeof sheetViewWarmIntervalMs === "number" && sheetViewWarmIntervalMs > 0
      ? sheetPageReads.keepWarm(
          {
            ...(memberSheet ? { member: () => readMemberSheet(memberSheet) } : {}),
            ...(callSheet
              ? {
                  call: {
                    load: () => previewCallSheetPush(service, callSheet, {}),
                    keep: (value: unknown) =>
                      !(typeof value === "object" && value !== null && "error" in value),
                  },
                }
              : {}),
          },
          sheetViewWarmIntervalMs,
        )
      : undefined;
  // The OpenReview forms walk takes about 24 s; start it at boot so the first visit after a
  // restart is handed forms instead of an empty list. Same switch as the sheet warming.
  if (stopSheetViewWarm && openReviewWorkflow) {
    void openReviewWorkflow.readForms({ waitMs: 0 }).catch(() => {});
  }
  // Calendar reads are a gog process each (about 1.5 s). The meetings pages' fixed read is warmed
  // from boot, and every read a page has made recently is read again behind it, so the Calendar
  // tab, group meetings and the attendance nudges never wait on Google. Same switch.
  const stopCalendarWarm = stopSheetViewWarm
    ? calendarEvents.keepWarm(sheetViewWarmIntervalMs!, () => {
        const calendar = resolveLabCalendar();
        return [
          { calendarId: calendar.id, max: 250 },
          // The Calendar tab's first read: this month in the lab's zone, as monthWindow builds it.
          { calendarId: calendar.id, ...calendarMonthWindow(calendar.timezone), max: 250 },
        ];
      })
    : undefined;
  // The attendance-nudge preview's invite list has its own day-long cache; fill it now, so the
  // first preview after a restart does not wait on gog. It swallows its own failures.
  if (stopSheetViewWarm) {
    void Promise.resolve()
      .then(() => readGroupMeetingInvite(ctx, ctx.service.groupMeetingSchedule()))
      .catch(() => {});
  }
  const server = createServer(async (req, res) => {
    try {
      try {
        await trackApiUsage(req, res, apiUsage, () => routeRequest(req, res, ctx));
      } finally {
        // A write that failed part-way may still have reached the sheet.
        sheetPageReads.noteRequest(
          req.method,
          new URL(req.url ?? "/", "http://localhost").pathname,
        );
      }
    } catch (error) {
      if (error instanceof PayloadTooLargeError) {
        sendJson(res, 413, { error: { message: error.message } });
        return;
      }
      if (error instanceof ApiTokenRateLimitedError) {
        res.setHeader("Retry-After", String(error.retryAfterSeconds));
        sendJson(res, 429, {
          error: { message: error.message },
          retry_after_seconds: error.retryAfterSeconds,
        });
        return;
      }
      // The cause goes to the service log, not the caller: a raw message can carry a file path, a
      // query or a record's contents, and a CLI token can provoke errors in bulk.
      console.error("adminbot request failed", req.method, req.url?.split("?")[0], error);
      sendJson(res, 500, { error: { message: "AdminBot hit an internal error" } });
    }
  });
  return {
    server,
    service,
    auth,
    // Exposed for the same reason `service` and `auth` are: tests drive this object graph
    // directly to set up state that has no HTTP route, such as an observation dated three days
    // ago. Nothing in production reaches for it.
    store,
    // The hourly timer's body, callable directly so a test can run a day's sweep on demand.
    runCvSweep: (now?: Date) => runCvDailySweep(ctx, service, now),
    // The location sheet timer's body, for the same reason.
    runLocationSheetSync: (now?: Date) => runLocationSheetSync(ctx, now),
    async listen(port = 8765, host = "127.0.0.1") {
      await listen(server, port, host);
      localOrigin = loopbackOrigin(server, host, port);
      // Parse the audit log once now, off any request. The first read after a restart parsed ~10k
      // events (a quarter of a second on Aurora) inside whichever admin request came first:
      // automation health, the audit read, profile and nudge reads all walk it. Later reads reuse
      // the kept list (persistence/sqlite.audit.ts), so this costs nothing when nobody needs it.
      setTimeout(() => {
        try {
          store.listAuditEvents();
        } catch {
          // A store closed before the timer fired (a short-lived test server) has nothing to warm.
        }
      }, 0).unref();
      return `http://${host}:${port}`;
    },
    close() {
      if (slackChannelNamingSweepTimer) {
        clearInterval(slackChannelNamingSweepTimer);
      }
      if (meetupSweepTimer) {
        clearInterval(meetupSweepTimer);
      }
      clearInterval(deliveryRetryTimer);
      clearTimeout(cvSweepFirstCheck);
      clearTimeout(checkinCalendarFirst);
      clearInterval(checkinCalendarTimer);
      clearTimeout(locationSheetFirstCheck);
      if (locationSheetTimer) {
        clearInterval(locationSheetTimer);
      }
      stopSheetViewWarm?.();
      stopCalendarWarm?.();
      if (cvSweepTimer) {
        clearInterval(cvSweepTimer);
      }
      apiUsage.flush();
      closeDurable();
    },
  };
}

function serviceOptions(options: AdminBotMockServiceOptions): AdminBotServiceOptions {
  return {
    deadlineDataset: () => readDeadlineDataset(),
    ...(options.now ? { now: options.now } : {}),
    ...(typeof options.auditRetentionDays === "number"
      ? { auditRetentionDays: options.auditRetentionDays }
      : {}),
    ...(options.executor ? { executor: options.executor } : {}),
    ...(typeof options.nudgeCampaignPaceMs === "number"
      ? { nudgeCampaignPaceMs: options.nudgeCampaignPaceMs }
      : {}),
    ...(options.reviewSlackProfilePhoto
      ? { reviewSlackProfilePhoto: options.reviewSlackProfilePhoto }
      : {}),
    ...(options.polishSlackProfilePhoto
      ? { polishSlackProfilePhoto: options.polishSlackProfilePhoto }
      : {}),
    ...(options.driveProbe ? { driveProbe: options.driveProbe } : {}),
    ...(options.oneOnOneFolderReader ? { oneOnOneFolderReader: options.oneOnOneFolderReader } : {}),
    ...(typeof options.oneOnOneFolderCheckDelayMs === "number"
      ? { oneOnOneFolderCheckDelayMs: options.oneOnOneFolderCheckDelayMs }
      : {}),
    ...(options.slidesWorkingGroups ? { slidesWorkingGroups: options.slidesWorkingGroups } : {}),
    // Defaulted here rather than injected from the launcher, like `venuePapersReader` above:
    // both are credential-free reads of a public API, so the composition root has nothing to add
    // and a deployment gets them by existing. The Drive probe is the one that needs an account,
    // which is why it is the one that stays injected.
    arxivProbe: options.arxivProbe ?? createArxivProbe(),
    openReviewProbe: options.openReviewProbe ?? createOpenReviewForumProbe(),
  };
}

async function routeRequest(req: IncomingMessage, res: ServerResponse, ctx: AdminBotRouteContext) {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  // The public meeting check-in page (./server.meeting-checkin.ts). Ahead of the CORS gate: its
  // own form posts carry this service's Origin, and it sends no CORS headers for anyone to read.
  if (
    url.pathname.startsWith(MEETING_CHECKIN_PREFIX) &&
    (await serveMeetingCheckin(
      req,
      res,
      url,
      ctx.service,
      ctx.meetingCheckinLimiter,
      remoteIp(req, ctx.trustProxyHeaders),
      async (request) => {
        // Signed in to AdminBot in this browser, either carried over from the Control UI or on
        // this host: the session names the member, so checking in is one tap. SameSite=Lax keeps
        // another site's form from posting with it. An admin viewing as somebody is not them.
        for (const token of [cookieToken(request, CHECKIN_SESSION_COOKIE), cookieToken(request)]) {
          const principal = token ? await ctx.auth.resolveSession(token) : undefined;
          if (principal?.kind === "member" && !principal.impersonator) {
            return principal.member;
          }
        }
        return undefined;
      },
      requestIsSecure(req, ctx.trustProxyHeaders),
      ctx.trustProxyHeaders,
      ctx.meetingCheckinSignin,
    ))
  ) {
    return;
  }
  if (!applyCors(req, res, ctx.allowedOrigins, ctx.refusedOrigins, ctx.trustProxyHeaders)) {
    sendJson(res, 403, { error: { message: "origin is not allowed" } });
    return;
  }
  if (req.method === "OPTIONS") {
    // CORS preflight: headers already set by applyCors; body-less 204.
    res.statusCode = 204;
    res.end();
    return;
  }

  if (!(await authorizePersonalTokenRequest(req, res, ctx, url))) return;

  // Login-free pages, the deadline feed and photos (./server.public.ts).
  if (servePublicRoute(req, res, url, ctx)) {
    return;
  }
  if (url.pathname.startsWith("/auth/")) {
    await handleAuthRoute(req, res, ctx, url);
    return;
  }

  if (req.method === "POST" && url.pathname === "/public/deadline-proposals") {
    await handlePublicDeadlineProposal(
      req,
      res,
      ctx.service,
      ctx.publicDeadlineLimiter,
      remoteIp(req, ctx.trustProxyHeaders),
      DEADLINE_VENUES,
    );
    return;
  }

  // PaperMentor's roster read, on its own token (./server.papermentor-affiliations.ts).
  if (url.pathname === PAPERMENTOR_AFFILIATIONS_PATH) {
    await handlePaperMentorAffiliations(req, res, ctx.paperMentorToken, () =>
      ctx.store.listLabMembers(),
    );
    return;
  }

  const principal = await resolvePrincipal(req, ctx);
  if (!principal) {
    if (!isAnonymousRoute(req.method, url.pathname)) {
      sendJson(res, 401, { error: { message: "authentication required" } });
      return;
    }
    const ip = remoteIp(req, ctx.trustProxyHeaders);
    if (!ctx.anonymousRateLimiter.check(ip)) {
      ctx.service.recordAnonymousReimbursementUse({
        route: url.pathname,
        outcome: "rate_limited",
        ...(ip ? { ip } : {}),
      });
      sendJson(res, 429, {
        error: { message: "too many reimbursement requests; please try again later" },
      });
      return;
    }
    ctx.service.recordAnonymousReimbursementUse({
      route: url.pathname,
      outcome: "accepted",
      ...(ip ? { ip } : {}),
    });
    await handleAuthenticatedRoute(req, res, ctx, url, {
      kind: "anonymous",
      ...(ip ? { ip } : {}),
    });
    return;
  }
  // Audit lines written anywhere under this request name the token it came with, if any.
  await runWithApiToken(principal.kind === "member" ? principal.apiToken : undefined, () =>
    handleAuthenticatedRoute(req, res, ctx, url, principal),
  );
}

async function handleAuthenticatedRoute(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: AdminBotRouteContext,
  url: URL,
  principal: AdminBotPrincipal,
): Promise<void> {
  // Re-assert the anonymous boundary here rather than trusting the caller: this function is the
  // single entry point for every authenticated route, so a route added later is denied to
  // anonymous callers unless it is explicitly added to ANONYMOUS_ROUTES.
  if (principal.kind === "anonymous" && !isAnonymousRoute(req.method, url.pathname)) {
    sendJson(res, 401, { error: { message: "authentication required" } });
    return;
  }
  if (principal.kind === "member") {
    // Re-read the row on every request: a saved answer unlocks immediately, and clearing it
    // locks again even when the member's session predates the change.
    const member = ctx.store.getLabMember(principal.member.id);
    if (
      !member ||
      isBlockedByProfile(member, req.method, url.pathname, Boolean(principal.impersonator))
    ) {
      sendJson(res, 403, {
        error: {
          code: "profile_incomplete",
          message: "Complete the required fields in My Profile before using AdminBot.",
          missing_fields: member ? missingMandatoryProfileFields(member) : [],
        },
      });
      return;
    }
    // The same window as the signed-in website. Keep command payloads and non-CLI traffic unchanged.
    if (!principal.impersonator && req.headers["user-agent"]?.startsWith("adminbot-cli/")) {
      const notice = ctx.store.getSettings()?.maintenance_notice;
      const phase = notice && maintenancePhase(notice, Date.now());
      if (notice && phase) {
        const value = { phase, message: notice.message, show_at: notice.show_at };
        res.setHeader(
          "X-AdminBot-Announcement",
          Buffer.from(JSON.stringify(value)).toString("base64url"),
        );
      }
    }
  }
  // Practice mode: a practising account's writes stop here, before any handler, and are logged as
  // "practice — not sent". What does run (reads, the passthrough list) runs under its practice
  // actor so the execute chokepoint refuses any send as a second line of defence.
  const practiceActor = principal.kind === "member" ? practiceActorFor(ctx, principal) : undefined;
  // Except a new member completing their own profile (see isOwnProfileCompletion): re-read, as the
  // profile gate does, so a session older than the profile is judged on the row as it is now.
  const freshMember =
    principal.kind === "member" && !principal.impersonator
      ? ctx.store.getLabMember(principal.member.id)
      : undefined;
  const ownProfileCompletion =
    freshMember !== undefined && isOwnProfileCompletion(freshMember, req.method, url.pathname);
  if (
    practiceActor &&
    !ownProfileCompletion &&
    (await refusePracticeWrite({
      req,
      res,
      url,
      ctx,
      actor: practiceActor,
      routes: AUTHENTICATED_ROUTES,
    }))
  ) {
    return;
  }
  let handled: boolean;
  try {
    const dispatch = () => dispatchRoute(AUTHENTICATED_ROUTES, { req, res, url, ctx, principal });
    handled = await (practiceActor ? runWithPractice(practiceActor, dispatch) : dispatch());
  } catch (error) {
    // A handler that threw is about to become a 500 in createServer's catch. Note it in the error
    // log on the way past, where the member is still known, and let it carry on unchanged. The two
    // errors that are the caller's doing (too large, too fast) are answered 413 and 429, not 500.
    if (!(error instanceof PayloadTooLargeError) && !(error instanceof ApiTokenRateLimitedError)) {
      recordServerRouteError(ctx, { error, method: req.method, pathname: url.pathname }, principal);
    }
    throw error;
  }
  if (handled) {
    return;
  }
  sendJson(res, 404, { error: { message: "not found" } });
}

function envInteger(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) {
    return fallback;
  }
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function trimmedEnv(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed || undefined;
}

/** `ADMINBOT_MEMBER_APPROVER_IDS` (or `ADMINBOT_PI_APPROVER_IDS`) as a list: comma- or space-separated, blanks dropped. */
export function parseMemberApproverIds(value: string | undefined): string[] {
  return [
    ...new Set(
      (value ?? "")
        .split(/[\s,]+/u)
        .map((id) => id.trim())
        .filter(Boolean),
    ),
  ];
}

/** The address this process can reach its own listener on, whatever interface it was bound to. */
function loopbackOrigin(server: Server, host: string, port: number): string {
  const bound = server.address();
  const actualPort = bound && typeof bound === "object" ? bound.port : port;
  const name =
    host === "0.0.0.0" || host === ""
      ? "127.0.0.1"
      : host === "::"
        ? "[::1]"
        : host.includes(":")
          ? `[${host}]`
          : host;
  return `http://${name}:${actualPort}`;
}

async function listen(server: Server, port: number, host: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });
}
