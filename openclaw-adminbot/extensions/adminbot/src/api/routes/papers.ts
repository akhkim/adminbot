import type {
  AdminBotPaperAuthorNudgeRequest,
  AdminBotPaperRecordInput,
} from "../../contracts/actions.js";
import type { AdminBotPaperSlotInput } from "../../contracts/paper-slots.js";
import { resolveAutoSocialConfig } from "../../workflows/papers/auto-social.js";
import { resolvePaperPdfSource } from "../../workflows/papers/paper-pdf-source.js";
import { paperForResponse } from "../../workflows/papers/paper-response.js";
import { readXAnnouncement, readXCredits } from "../../workflows/papers/x-draft.js";
import {
  asString,
  readJson,
  readJsonOrEmpty,
  readRecord,
  sendJson,
  sendServiceResult,
} from "../server.http.js";
import { handleExternalAuthor } from "../server.external-author.js";
import { handlePaperProgress } from "../server.paper-progress.js";
import {
  adminSessionOnly,
  canGivePiReview,
  isPrivileged,
  memberOnly,
  principalActor,
  privilegedOnly,
  requireMaintainer,
} from "./guards.js";
// Paper records, their evidence slots, and the per-paper cycle.
//
// Cut from server.ts's handleAuthenticatedRoute. Each route states its audience with a guard
// decorator from guards.ts; the order below is the order the old if-chain tried them in.
import { internalPeerReviewRoutes } from "./internal-peer-review.js";
import { readListPage, limitParam } from "./query-params.js";
import { del, get, patch, post, put, type Route, type RouteHandler } from "./router.js";
import { principalRole, sendNotModified, versionEtag } from "./version-etag.js";

// 20 MB of PDF, plus base64's third and the JSON around it. Matches the Control UI's own check.
export const LINKEDIN_DRAFT_BODY_LIMIT_BYTES = Math.ceil(20 * 1024 * 1024 * 1.4);

export const papersRoutes: readonly Route[] = [
  ...internalPeerReviewRoutes,
  get(/^\/papers\/([^/]+)\/recent-edits$/u, ({ res, url, principal, ctx, params }) => {
    const { service } = ctx;
    // The viewer goes to the service, which owns the ownership rule -- the same shape
    // GET /papers/:id/slots uses, so the history cannot become a way around the check the
    // checklist already makes.
    sendServiceResult(
      res,
      service.listRecentUpdatesForPaper(
        decodeURIComponent(params[1]!),
        {
          ...(principal.kind === "member" ? { memberId: principal.member.id } : {}),
          isAdmin: isPrivileged(principal),
        },
        limitParam(url),
      ),
    );
  }),
  // Both announcement drafts share one handler, as they did when the old if-chain matched the
  // two paths in a single branch; the X variant differs only in its extra fields, its arXiv-first
  // PDF source and its runner.
  post("/papers/linkedin-draft", draftAnnouncement),
  post("/papers/x-draft", draftAnnouncement),
  // A member's own active projects, for the sidebar and the project cards. The service token has
  // no "own" papers, so it is refused rather than answered with somebody's; the member id comes
  // from the session and never from the query, so `?member_id=` cannot widen it.
  get(
    "/my/projects",
    memberOnly(
      ({ res, principal, ctx }) => {
        sendServiceResult(res, ctx.service.listMyProjects(principal.member.id));
      },
      { status: 403, message: "member session required" },
    ),
  ),
  get(
    /^\/my\/projects\/([^/]+)\/weekly-updates$/u,
    memberOnly(({ res, ctx, principal, params }) => {
      const paperId = decodeURIComponent(params[1]!);
      const updates = ctx.store.listPaperWeeklyUpdates({ paperId, memberId: principal.member.id });
      sendJson(res, 200, { updates });
    }),
  ),
  // Every member's projects, so admins only, and checked here rather than by hiding the tab.
  get(
    "/lab/projects",
    privilegedOnly(({ res, ctx }) => {
      // The body is the same for every admin, and moves only with its tables and the clock (status
      // turns dormant by the day), so a revisit costs one counter read and a 304.
      const version = ctx.service.labProjectsVersion();
      const etag =
        version === undefined
          ? undefined
          : versionEtag("lab-projects", [version, new Date().toISOString().slice(0, 10)]);
      if (etag && sendNotModified(res, etag)) {
        return;
      }
      sendServiceResult(res, ctx.service.listLabProjects(), { etag });
    }),
  ),
  get(
    "/papers/relevant",
    memberOnly(
      ({ res, principal, ctx }) => {
        const { service } = ctx;
        const result = service.listPapersRelevantToMember(principal.member.id);
        if (result.ok && principal.apiToken?.role === "power_user" && !isPrivileged(principal)) {
          sendJson(res, 200, {
            papers: result.payload.papers.map(({ id, title, venue }) => ({ id, title, venue })),
          });
          return;
        }
        sendServiceResult(res, result);
      },
      { status: 400, message: "member principal required" },
    ),
  ),
  get("/papers", ({ res, url, principal, ctx }) => {
    const { service } = ctx;
    // The viewer's own papers only (contracts/paper-involvement.ts): the Dashboard and Profile
    // draw nothing else, and for a lab with hundreds of papers the whole list was most of their
    // load. Same projection as the full list, so a row is identical whichever read brought it.
    if (
      url.searchParams.get("scope") === "mine" ||
      (principal.kind === "member" &&
        principal.apiToken?.role === "power_user" &&
        !isPrivileged(principal))
    ) {
      if (principal.kind !== "member") {
        sendJson(res, 400, { error: { message: "member principal required" } });
        return;
      }
      const { id, name } = principal.member;
      // The filter reads the member's id and name, so both are in the tag.
      const version = ctx.store.paperVersion?.();
      const etag =
        version === undefined
          ? undefined
          : versionEtag("papers.mine", [version, principalRole(principal), id, name]);
      if (etag && sendNotModified(res, etag)) {
        return;
      }
      sendJson(
        res,
        200,
        {
          papers: ctx.service.listOwnedPapers(principal.member).map(paperForResponse),
        },
        { etag },
      );
      return;
    }
    const page = readListPage(url);
    if (page === "invalid") {
      sendJson(res, 400, { error: { message: "invalid list pagination or search" } });
      return;
    }
    const version = ctx.store.paperVersion?.();
    const etag =
      version === undefined
        ? undefined
        : versionEtag("papers", [
            version,
            principalRole(principal),
            page?.limit,
            page?.offset,
            page?.q,
          ]);
    if (etag && sendNotModified(res, etag)) {
      return;
    }
    sendServiceResult(res, service.listPapers(page), { etag });
  }),
  get(
    "/papers/paperflow-stages",
    privilegedOnly(({ res, url, ctx }) => {
      const { service } = ctx;
      sendServiceResult(
        res,
        service.collectPaperflowStageNudges(url.searchParams.get("now") ?? undefined),
      );
    }),
  ),
  post(
    /^\/papers\/([^/]+)\/weekly-updates$/u,
    memberOnly(async ({ req, res, principal, ctx, params }) => {
      const { service } = ctx;
      const body = readRecord(await readJson(req));
      sendServiceResult(
        res,
        service.savePaperWeeklyUpdate({
          paperId: decodeURIComponent(params[1]),
          memberId: principal.member.id,
          body: asString(body.body),
          ...(typeof body.week_start === "string" ? { weekStart: body.week_start } : {}),
        }),
      );
    }),
  ),
  get(/^\/papers\/([^/]+)\/weekly-updates$/u, ({ res, params, ctx, principal }) => {
    if (
      principal.kind === "member" &&
      principal.apiToken?.role === "power_user" &&
      !isPrivileged(principal)
    ) {
      sendJson(res, 200, {
        updates: ctx.store.listPaperWeeklyUpdates({
          paperId: decodeURIComponent(params[1]),
          memberId: principal.member.id,
        }),
      });
      return;
    }
    const { service } = ctx;
    sendServiceResult(res, service.listPaperWeeklyUpdates(decodeURIComponent(params[1])));
  }),
  // Ask one author whether this paper and another record are the same paper. Sends AdminBot's
  // fixed question at once; the reply merges, closes or goes to the email review queue on its own
  // (service.duplicate-check.ts). Asking the same person about the same pair again sends nothing.
  post(
    /^\/papers\/([^/]+)\/duplicate-check$/u,
    privilegedOnly(async ({ req, res, ctx, params }) => {
      const { service } = ctx;
      const body = readRecord(await readJson(req));
      sendServiceResult(
        res,
        await service.askDuplicatePaperCheck({
          survivorId: decodeURIComponent(params[1]),
          duplicateId: asString(body.duplicate_id),
          memberId: asString(body.member_id),
        }),
      );
    }),
  ),
  // Nudge a paper's authors in print order, skipping the ones AdminBot may not nudge, or, when
  // every linked author is off the nudge list, one group email to all of them
  // (service.paper-author-nudge.ts). A preview unless the body says `dry_run: false`, which the
  // CLI sends only with --live. Maintainers only: CLI-only messaging tools belong to maintainers.
  post(
    /^\/papers\/([^/]+)\/nudge$/u,
    async ({ req, res, principal, ctx, params }) => {
      if (!requireMaintainer(res, principal)) {
        return;
      }
      const { service } = ctx;
      const body = readRecord(await readJsonOrEmpty(req)) as AdminBotPaperAuthorNudgeRequest;
      sendServiceResult(
        res,
        await service.nudgePaperAuthors(
          decodeURIComponent(params[1]),
          body,
          principalActor(principal),
        ),
      );
    },
  ),
  post(
    "/papers/paperflow-evidence",
    privilegedOnly(async ({ req, res, principal, ctx }) => {
      const { service } = ctx;
      const body = readRecord(await readJson(req));
      sendServiceResult(
        res,
        service.recordPaperflowEvidence({
          paperId: typeof body.paper_id === "string" ? body.paper_id : "",
          stage: typeof body.stage === "string" ? body.stage : "",
          actor: principalActor(principal),
          ...(typeof body.message_id === "string" ? { messageId: body.message_id } : {}),
          ...(typeof body.subject === "string" ? { subject: body.subject } : {}),
          ...(typeof body.sender === "string" ? { sender: body.sender } : {}),
          ...(typeof body.confidence === "number" ? { confidence: body.confidence } : {}),
          // An admin closing a stage by hand is not held to the classifier's confidence floor --
          // they are the confirmation the floor exists to demand.
          ...(body.recorded_by === "admin" ? { recordedBy: "admin" as const } : {}),
        }),
      );
    }),
  ),
  put(/^\/papers\/([^/]+)\/slots\/([^/]+)$/u, async ({ req, res, principal, ctx, params }) => {
    const { service } = ctx;
    if (principal.kind !== "member" && !isPrivileged(principal)) {
      sendJson(res, 401, { error: { message: "authentication required" } });
      return;
    }
    const body = readRecord(await readJson(req));
    sendServiceResult(
      res,
      service.setPaperSlot({
        paperId: decodeURIComponent(params[1]),
        slot: decodeURIComponent(params[2]),
        input: body as AdminBotPaperSlotInput,
        memberId: principal.kind === "member" ? principal.member.id : principalActor(principal),
        privileged: isPrivileged(principal),
        piApprover: canGivePiReview(ctx, principal),
        viewAs: principal.kind === "member" && principal.impersonator !== undefined,
      }),
    );
  }),
  post(
    /^\/papers\/([^/]+)\/slots\/([^/]+)\/waive$/u,
    adminSessionOnly(async ({ req, res, principal, ctx, params }) => {
      const { service } = ctx;
      const body = (await readJson(req)) as { reason?: string };
      sendServiceResult(
        res,
        service.waivePaperSlot({
          paperId: decodeURIComponent(params[1]),
          slot: decodeURIComponent(params[2]),
          reason: String(body?.reason ?? ""),
          memberId: principalActor(principal),
          piApprover: canGivePiReview(ctx, principal),
          viewAs: principal.kind === "member" && principal.impersonator !== undefined,
        }),
      );
    }),
  ),
  get(/^\/papers\/([^/]+)\/slots$/u, ({ res, principal, params, ctx }) => {
    const { service } = ctx;
    // The viewer decides whether the arXiv password comes back at all -- authors and admins only.
    sendServiceResult(
      res,
      service.listPaperSlots(decodeURIComponent(params[1]), {
        personalEntriesOnly:
          principal.kind === "member" &&
          principal.apiToken?.role === "power_user" &&
          !isPrivileged(principal),
        ...(principal.kind === "member" ? { memberId: principal.member.id } : {}),
        isAdmin: isPrivileged(principal),
      }),
    );
  }),
  post(/^\/papers\/([^/]+)\/social-drafts$/u, async ({ req, res, principal, ctx, params }) => {
    const { service } = ctx;
    if (principal.kind !== "member" && !isPrivileged(principal)) {
      sendJson(res, 401, { error: { message: "authentication required" } });
      return;
    }
    const body = readRecord(await readJson(req, 3_000_000));
    sendServiceResult(
      res,
      service.saveSocialDraft({
        paperId: decodeURIComponent(params[1]),
        platform: String(body.platform ?? ""),
        body: String(body.body ?? ""),
        ...(body.x_thread !== undefined ? { xThread: body.x_thread } : {}),
        ...(typeof body.model === "string" ? { model: body.model } : {}),
        memberId: principal.kind === "member" ? principal.member.id : principalActor(principal),
        privileged: isPrivileged(principal),
      }),
    );
  }),
  // The announcement drafts AdminBot writes by itself (scripts/adminbot-auto-social-cron.sh, run
  // hourly). `?dry_run=1` returns the papers it would write up, calling no model and saving nothing.
  post(
    "/papers/social-drafts/auto/run",
    privilegedOnly(async ({ res, url, principal, ctx }) => {
      sendServiceResult(
        res,
        await ctx.service.sweepAutoSocialDrafts(
          {
            draftLinkedInPost: ctx.draftLinkedInPost,
            draftXPost: ctx.draftXPost,
            readArxivPdfBase64: ctx.readArxivPdfBase64,
            ...(ctx.readDrivePdfBase64 ? { readDrivePdfBase64: ctx.readDrivePdfBase64 } : {}),
          },
          principalActor(principal),
          resolveAutoSocialConfig(process.env),
          { dryRun: url.searchParams.get("dry_run") === "1" },
        ),
      );
    }),
  ),
  post(/^\/papers\/social-drafts\/([^/]+)\/circulate$/u, ({ res, principal, params, ctx }) => {
    const { service } = ctx;
    if (principal.kind !== "member" && !isPrivileged(principal)) {
      sendJson(res, 401, { error: { message: "authentication required" } });
      return;
    }
    sendServiceResult(
      res,
      service.circulateSocialDraft({
        draftId: decodeURIComponent(params[1]),
        memberId: principal.kind === "member" ? principal.member.id : principalActor(principal),
        privileged: isPrivileged(principal),
      }),
    );
  }),
  post(
    /^\/papers\/social-drafts\/([^/]+)\/consent$/u,
    memberOnly(async ({ req, res, principal, ctx, params }) => {
      const { service } = ctx;
      const body = readRecord(await readJson(req));
      sendServiceResult(
        res,
        service.recordSocialConsent({
          draftId: decodeURIComponent(params[1]),
          memberId: principal.member.id,
          decision: String(body.decision ?? ""),
          ...(typeof body.comment === "string" ? { comment: body.comment } : {}),
        }),
      );
    }),
  ),
  del(
    /^\/conferences\/([^/]+)\/trip$/u,
    memberOnly(({ res, principal, params, ctx }) => {
      const { service } = ctx;
      sendServiceResult(
        res,
        service.withdrawConferenceTrip({
          conferenceKey: decodeURIComponent(params[1]),
          memberId: principal.member.id,
        }),
      );
    }),
  ),
  put(
    /^\/conferences\/([^/]+)\/trip$/u,
    memberOnly(async ({ req, res, principal, ctx, params }) => {
      const { service } = ctx;
      const body = readRecord(await readJson(req));
      sendServiceResult(
        res,
        service.setConferenceTrip({
          conferenceKey: decodeURIComponent(params[1]),
          memberId: principal.member.id,
          intent: String(body.intent ?? ""),
          funding: String(body.funding ?? ""),
          needsLodging: body.needs_lodging === true,
          needsVisaLetter: body.needs_visa_letter === true,
          ...(typeof body.arrival_on === "string" ? { arrivalOn: body.arrival_on } : {}),
          ...(typeof body.departure_on === "string" ? { departureOn: body.departure_on } : {}),
          ...(typeof body.paper_id === "string" ? { paperId: body.paper_id } : {}),
          ...(typeof body.notes === "string" ? { notes: body.notes } : {}),
        }),
      );
    }),
  ),
  put(/^\/papers\/([^/]+)\/attendees$/u, async ({ req, res, principal, ctx, params }) => {
    const { service } = ctx;
    if (principal.kind !== "member" && !isPrivileged(principal)) {
      sendJson(res, 401, { error: { message: "authentication required" } });
      return;
    }
    const body = readRecord(await readJson(req));
    sendServiceResult(
      res,
      service.setConferenceAttendee({
        paperId: decodeURIComponent(params[1]),
        name: String(body.name ?? ""),
        ...(typeof body.member_id === "string" ? { memberId: body.member_id } : {}),
        attending: String(body.attending ?? ""),
        actorId: principal.kind === "member" ? principal.member.id : principalActor(principal),
        privileged: isPrivileged(principal),
      }),
    );
  }),
  put(
    /^\/papers\/([^/]+)\/reimbursements\/([^/]+)$/u,
    async ({ req, res, principal, ctx, params }) => {
      const { service } = ctx;
      if (principal.kind !== "member" && !isPrivileged(principal)) {
        sendJson(res, 401, { error: { message: "authentication required" } });
        return;
      }
      const body = readRecord(await readJson(req));
      sendServiceResult(
        res,
        service.setPaperReimbursement({
          paperId: decodeURIComponent(params[1]),
          memberId: decodeURIComponent(params[2]),
          status: String(body.status ?? ""),
          actorId: principal.kind === "member" ? principal.member.id : principalActor(principal),
          privileged: isPrivileged(principal),
        }),
      );
    },
  ),
  // One paper, readable by whoever can read GET /papers, in the same projection. After every literal
  // `/papers/<name>` GET (here and in paper-admin.ts, which is mounted first), which it would
  // otherwise swallow.
  // Moves one paper's stage without a client-side read-modify-write of the whole record.
  patch(/^\/papers\/([^/]+)\/external-author$/u, memberOnly(handleExternalAuthor)),
  patch(/^\/papers\/([^/]+)\/progress$/u, memberOnly(handlePaperProgress)),
  get(/^\/papers\/([^/]+)$/u, ({ res, params, ctx }) => {
    sendServiceResult(res, ctx.service.getPaper(decodeURIComponent(params[1])));
  }),
  put(/^\/papers\/([^/]+)$/u, async ({ req, res, principal, ctx, params }) => {
    const { service } = ctx;
    const paperId = decodeURIComponent(params[1]);
    // Admins and automation write any paper. A plain member gets the narrower self-service path:
    // their own submissions only, and without the governance fields the paper flow owns.
    if (isPrivileged(principal)) {
      const body = (await readJson(req)) as AdminBotPaperRecordInput;
      // Automation principals have no member to name; they fall through as an unattributed write.
      sendServiceResult(
        res,
        service.upsertPaper(
          { ...body, id: paperId },
          principal.kind === "member" ? { source: "admin", actor: principal.member.id } : {},
        ),
      );
      return;
    }
    if (principal.kind !== "member") {
      sendJson(res, 401, { error: { message: "authentication required" } });
      return;
    }
    const body = readRecord(await readJson(req));
    sendServiceResult(res, service.upsertOwnPaper(principal.member.id, { ...body, id: paperId }));
  }),
  del(/^\/papers\/([^/]+)$/u, ({ res, principal, params, ctx }) => {
    const { service } = ctx;
    const paperId = decodeURIComponent(params[1]);
    // Same split as the PUT above: an admin removes any paper, a member only one they authored.
    // Without the member branch the only way to undo a mistyped submission was to ask an admin.
    if (isPrivileged(principal)) {
      sendServiceResult(
        res,
        service.deletePaper(
          paperId,
          principal.kind === "member" ? { source: "admin", actor: principal.member.id } : {},
        ),
      );
      return;
    }
    if (principal.kind !== "member") {
      sendJson(res, 401, { error: { message: "authentication required" } });
      return;
    }
    sendServiceResult(res, service.deleteOwnPaper(principal.member.id, paperId));
  }),
];

// Generate a LinkedIn or X announcement draft. Deliberately NOT a proposal and NOT persisted:
// the draft is a suggestion a human copies, edits and posts by hand, so storing it would
// create a stale second copy of something whose only real version ends up on LinkedIn.
// Nothing here writes -- the PDF is read, the post is returned, both are then forgotten.
async function draftAnnouncement({ req, res, url, ctx, principal }: Parameters<RouteHandler>[0]) {
  const { service } = ctx;
  const isX = url.pathname === "/papers/x-draft";
  if (principal.kind === "anonymous") {
    sendJson(res, 401, { error: { message: "authentication required" } });
    return;
  }
  // A paper PDF can be attached here, so the default 1 MB JSON ceiling would refuse most real
  // papers once base64 has added its third.
  const body = readRecord(await readJson(req, LINKEDIN_DRAFT_BODY_LIMIT_BYTES));
  if (
    principal.kind === "member" &&
    !isPrivileged(principal) &&
    typeof body.paper_id === "string"
  ) {
    const paper = ctx.store.getPaper(body.paper_id);
    if (!paper || !service.memberOwnsPaper(principal.member, paper)) {
      sendJson(res, 404, { error: { message: "Project not found" } });
      return;
    }
  }
  let announcement;
  let credits;
  if (isX) {
    try {
      announcement = readXAnnouncement(body.announcement);
      credits = readXCredits(body.credits);
    } catch (error) {
      sendJson(res, 400, { error: { message: (error as Error).message } });
      return;
    }
  }
  let pdfBase64 = typeof body.pdf_base64 === "string" ? body.pdf_base64 : "";
  // A pasted abstract is the way out for a paper with no PDF anywhere AdminBot can read. The card
  // supplies the title and the author order, so nothing else has to be retyped.
  const pastedAbstract = typeof body.abstract === "string" ? body.abstract.trim() : "";
  let source: { title: string; authors: string[]; abstract: string } | undefined;
  if (pastedAbstract && !pdfBase64) {
    const paperId = typeof body.paper_id === "string" ? body.paper_id : "";
    if (!paperId) {
      sendJson(res, 400, {
        error: {
          message: "send paper_id with a pasted abstract so the title and authors are known",
        },
      });
      return;
    }
    if (pastedAbstract.length < 200) {
      sendJson(res, 400, {
        error: {
          message:
            "the pasted abstract is too short to ground a post (under 200 characters); paste the whole abstract",
        },
      });
      return;
    }
    const cycle = service.listPaperSlots(paperId);
    if (!cycle.ok) {
      sendServiceResult(res, cycle);
      return;
    }
    const { title, authors } = cycle.payload.paper;
    if (!title?.trim() || !authors?.length) {
      sendJson(res, 400, {
        error: {
          message:
            "the paper card needs a title and an author list before a draft can be written from a pasted abstract",
        },
      });
      return;
    }
    source = { title: title.trim(), authors, abstract: pastedAbstract };
    const arxiv = resolvePaperPdfSource(
      cycle.payload.slots,
      true,
      cycle.payload.paper.artifacts ?? {},
    );
    if (typeof body.url !== "string" && arxiv.kind === "arxiv") body.url = arxiv.url;
  }
  // An upload is no longer required. The author has usually already given the lab this exact
  // file -- `drive_pdf_arxiv` is the Drive copy of the PDF they intend to post, and the card
  // chases them for it -- so asking them to find it again was asking for their own homework.
  // An uploaded file still wins: it is the one the person in front of the dialog chose.
  if (!pdfBase64 && !source) {
    const paperId = typeof body.paper_id === "string" ? body.paper_id : "";
    if (!paperId) {
      sendJson(res, 400, {
        error: {
          message:
            "attach a PDF, paste the abstract, or send paper_id so the arXiv or Drive copy can be used",
        },
      });
      return;
    }
    const cycle = service.listPaperSlots(paperId);
    if (!cycle.ok) {
      sendServiceResult(res, cycle);
      return;
    }
    const source = resolvePaperPdfSource(
      cycle.payload.slots,
      isX,
      cycle.payload.paper.artifacts ?? {},
    );
    if (source.kind === "none") {
      sendJson(res, 400, { error: { message: source.reason } });
      return;
    }
    if (source.kind === "arxiv") {
      try {
        pdfBase64 = await ctx.readArxivPdfBase64(source.id);
      } catch (error) {
        sendJson(res, 502, { error: { message: (error as Error).message } });
        return;
      }
      if (typeof body.url !== "string") body.url = source.url;
    } else {
      if (
        principal.kind === "member" &&
        principal.apiToken?.role === "power_user" &&
        !isPrivileged(principal)
      ) {
        sendJson(res, 403, {
          error: {
            message:
              "Attach the PDF you can access or paste its abstract. This credential cannot fetch private files as the lab Drive account.",
          },
        });
        return;
      }
      if (!ctx.readDrivePdfBase64) {
        sendJson(res, 503, {
          error: {
            message: "this deployment cannot read Drive files; attach the PDF here instead",
          },
        });
        return;
      }
      try {
        pdfBase64 = await ctx.readDrivePdfBase64(source.fileId);
      } catch (error) {
        sendJson(res, 502, {
          error: {
            message: `could not read the Drive copy (${(error as Error).message}); attach the PDF here instead`,
          },
        });
        return;
      }
      if (!pdfBase64) {
        sendJson(res, 502, {
          error: { message: "the Drive copy came back empty; attach the PDF here instead" },
        });
        return;
      }
    }
  }
  const membersResult = service.listLabMembers();
  const members = membersResult.ok ? membersResult.payload.members : [];
  try {
    const draft = await (isX ? ctx.draftXPost : ctx.draftLinkedInPost)({
      ...(announcement ? { announcement } : {}),
      ...(credits ? { credits } : {}),
      pdfBase64,
      ...(source ? { source } : {}),
      members,
      ...(typeof body.url === "string" ? { url: body.url } : {}),
      ...(typeof body.venue === "string" ? { venue: body.venue } : {}),
      ...(typeof body.note === "string" ? { note: body.note } : {}),
    });
    sendJson(res, 200, draft);
  } catch (error) {
    // The message names the missing env var or the extraction failure, and it is the only
    // thing the author can act on, so it is surfaced rather than swallowed into a 500.
    sendJson(res, 502, { error: { message: (error as Error).message } });
  }
}
