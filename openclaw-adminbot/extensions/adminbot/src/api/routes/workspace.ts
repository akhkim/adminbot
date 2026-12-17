// Settings, feedback, notifications, tab usage, and operator health reads.
//
// Cut from server.ts's handleAuthenticatedRoute. Each route states its audience with a guard
// decorator from guards.ts; the order below is the order the old if-chain tried them in.
import type { AdminBotSettingsInput } from "../../contracts/actions.js";
import type { AnnouncementInput } from "../../contracts/maintenance.js";
import { readLlmGatewayStatus } from "../../kernel/llm-gateway-client.js";
import { notificationFeed } from "../../workflows/members/notification-feed.js";
import {
  asString,
  readJson,
  readJsonOrEmpty,
  readRecord,
  sendJson,
  sendServiceResult,
} from "../server.http.js";
import {
  adminSessionOnly,
  isHeadProfessorAtKeyboard,
  memberOnly,
  principalActor,
  privilegedOnly,
  requireMaintainer,
} from "./guards.js";
import { asDays, limitParam } from "./query-params.js";
import { get, post, put, route, type Route } from "./router.js";

export const workspaceRoutes: readonly Route[] = [
  get("/announcements", ({ res, ctx, principal }) => {
    if (!requireMaintainer(res, principal)) return;
    sendJson(res, 200, ctx.service.currentAnnouncement());
  }),
  post("/announcements", async ({ req, res, ctx, principal }) => {
    if (!requireMaintainer(res, principal) || principal.kind !== "member") return;
    const body = (await readJson(req)) as AnnouncementInput;
    sendServiceResult(res, ctx.service.publishAnnouncement(body, principal.member.id));
  }),
  get("/ops/llm-load", async ({ res, ctx }) => {
    if (!process.env.LLM_GATEWAY_URL) {
      sendJson(res, 200, ctx.llmRouter.status());
      return;
    }
    try {
      sendJson(res, 200, await readLlmGatewayStatus());
    } catch {
      sendJson(res, 502, { error: { message: "shared LLM gateway is unreachable" } });
    }
  }),
  get(
    "/ops/failed-requests",
    privilegedOnly(({ res, ctx }) => {
      sendJson(res, 200, { requests: ctx.failedRequestLedger.list(100) });
    }),
  ),
  get(
    "/activity/updates",
    privilegedOnly(({ res, url, ctx }) => {
      const { service } = ctx;
      sendServiceResult(res, service.listRecentUpdates(limitParam(url)));
    }),
  ),
  post("/feedback", async ({ req, res, principal, ctx }) => {
    const { service } = ctx;
    // Any authenticated principal may leave feedback -- no privilege check, because a rating is
    // the one write in this service that a plain member is *more* entitled to than an admin. It
    // is not on the anonymous allowlist: the widget only renders on tabs behind a login, and an
    // open write endpoint on a publicly tunnelled service is a spam target for no gain. A public
    // surface that needs it later adds one line to ANONYMOUS_ROUTES, and the service already
    // stores anonymous rows (see adminBotFeedbackId).
    //
    // Who said it comes from the session, never from the body: a caller-named member id would let
    // anyone rate on anyone's behalf.
    const body = readRecord(await readJson(req));
    sendServiceResult(
      res,
      service.recordFeedback({
        featureId: asString(body.feature_id),
        rating: Number(body.rating),
        ...(typeof body.comment === "string" ? { comment: body.comment } : {}),
        ...(typeof body.github_file === "string" ? { githubFile: body.github_file } : {}),
        ...(principal.kind === "member"
          ? { memberId: principal.member.id, memberName: principal.member.name }
          : {}),
      }),
    );
  }),
  get(
    "/feedback",
    privilegedOnly(({ res, url, ctx }) => {
      const { service } = ctx;
      sendServiceResult(res, service.listFeedback(url.searchParams.get("feature_id") ?? undefined));
    }),
  ),
  get(
    "/settings",
    privilegedOnly(({ res, ctx }) => {
      const { service } = ctx;
      const settings = service.getSettings();
      // The PI approvers are host configuration (ADMINBOT_PI_APPROVER_IDS), not a stored setting:
      // reported here so the Control UI and CLI can see them, never accepted by the PUT below.
      sendServiceResult(
        res,
        settings.ok && settings.payload
          ? {
              ...settings,
              payload: { ...settings.payload, pi_approver_member_ids: [...ctx.piApproverIds] },
            }
          : settings,
      );
    }),
  ),
  put(
    "/settings",
    adminSessionOnly(async ({ req, res, ctx, principal }) => {
      const { service } = ctx;
      const body = (await readJson(req)) as AdminBotSettingsInput;
      // Naming the PI is naming who approves new members, so an admin who could rewrite it could
      // hand themselves that right. Once it is set, only the PI moves it; an unset one can still be
      // filled in by any admin, which is how a fresh deployment gets one at all.
      const head = service.headProfessorMemberId();
      if (
        head !== undefined &&
        body.head_professor_member_id !== undefined &&
        (body.head_professor_member_id?.trim() ?? "") !== head &&
        !isHeadProfessorAtKeyboard(ctx, principal)
      ) {
        sendJson(res, 403, { error: { message: "only the PI can change who the PI is" } });
        return;
      }
      sendServiceResult(res, service.updateSettings(body));
    }),
  ),
  get(
    "/sensitive-info",
    adminSessionOnly(async ({ res, ctx }) => {
      const { sensitiveInfo } = ctx;
      sendJson(res, 200, await sensitiveInfo.get());
    }),
  ),
  put(
    "/sensitive-info",
    adminSessionOnly(async ({ req, res, ctx }) => {
      const { sensitiveInfo } = ctx;
      const body = readRecord(await readJson(req));
      const markdown = typeof body.markdown === "string" ? body.markdown : "";
      sendJson(res, 200, await sensitiveInfo.update(markdown));
    }),
  ),
  route(
    "*",
    "/notifications",
    memberOnly(({ req, res, principal, ctx }) => {
      const { service } = ctx;
      if (req.method === "GET") {
        const listed = service.listMemberNotifications(principal.member.id);
        // Only this member-facing field may travel with the feed. Settings themselves are privileged.
        const notice = ctx.store.getSettings()?.maintenance_notice;
        // Each kind's card and every unread one: the read siblings a card stands for are never
        // drawn, so they stay on the server. See notificationFeed.
        sendServiceResult(
          res,
          listed.ok
            ? {
                ...listed,
                payload: {
                  notifications: notificationFeed(listed.payload.notifications),
                  ...(notice && Date.parse(notice.expires_at) > Date.now()
                    ? { maintenance_notice: notice }
                    : {}),
                },
              }
            : listed,
        );
        return;
      }
      sendJson(res, 405, { error: { message: "method not allowed" } });
    }),
  ),
  post(
    "/notifications/read",
    memberOnly(async ({ req, res, principal, ctx }) => {
      const { service } = ctx;
      const readBody = readRecord(await readJsonOrEmpty(req));
      const ids = Array.isArray(readBody.notification_ids)
        ? readBody.notification_ids.filter((id): id is string => typeof id === "string")
        : undefined;
      sendServiceResult(
        res,
        service.markMemberNotificationsRead(principal.member.id, ids?.length ? ids : undefined),
      );
    }),
  ),
  post(
    "/ui/tab-visits",
    memberOnly(
      async ({ req, res, principal, ctx }) => {
        const { service } = ctx;
        const visitBody = readRecord(await readJsonOrEmpty(req));
        sendServiceResult(
          res,
          service.recordTabVisit(principalActor(principal), {
            tab: asString(visitBody.tab),
            ...(principal.impersonator ? { impersonated: true } : {}),
          }),
        );
      },
      { status: 401, message: "sign in required" },
    ),
  ),
  get(
    "/ui/tab-visits",
    privilegedOnly(({ res, url, ctx }) => {
      const { service } = ctx;
      sendServiceResult(
        res,
        service.tabVisitReport({ days: asDays(url.searchParams.get("days")) }),
      );
    }),
  ),
  get(
    "/ui/tab-visits/rows",
    privilegedOnly(({ res, url, ctx }) => {
      const { service } = ctx;
      sendServiceResult(res, service.listTabVisits({ days: asDays(url.searchParams.get("days")) }));
    }),
  ),
];
