// Practice mode: the per-account switch, the member's own practice log and checklist, and the gate
// that stops a practising member's writes before any handler runs (kernel/practice-mode.ts says
// why every write, not only the sends).
import type { IncomingMessage, ServerResponse } from "node:http";
import { adminBotIsAdminOrAbove, type AdminBotPracticeAccount } from "../../contracts/actions.js";
import {
  PRACTICE_CHECKLIST,
  PRACTICE_NOT_SENT_CODE,
  PRACTICE_NOT_SENT_REASON,
  practiceChecklistItem,
  practiceIsBackground,
  practiceNotSentMessage,
  practicePassesThrough,
  practiceRequestPreview,
} from "../../kernel/practice-mode.js";
import type { AdminBotMemberPrincipal } from "../../workflows/identity/auth.js";
import { readJsonOrEmpty, readRecord, sendJson } from "../server.http.js";
import { refuseWhileImpersonating } from "./auth.js";
import type { AdminBotRouteContext } from "./context.js";
import { adminSessionOnly, memberOnly, principalActor } from "./guards.js";
import { get, put, type Route, type RouteMethod } from "./router.js";

/**
 * The member a request practises as, if any: the signed-in member, or on a "view as" session
 * either the member being viewed or the admin behind it. Either one practising is enough, so an
 * admin viewing as a practising member cannot send as them by accident.
 */
export function practiceActorFor(
  ctx: AdminBotRouteContext,
  principal: AdminBotMemberPrincipal,
): string | undefined {
  if (ctx.service.isPracticing(principal.member.id)) {
    return principal.member.id;
  }
  if (principal.impersonator && ctx.service.isPracticing(principal.impersonator.id)) {
    return principal.impersonator.id;
  }
  return undefined;
}

function routeExists(routes: readonly Route[], method: string, pathname: string): boolean {
  return routes.some(
    (entry) =>
      (entry.methods === "*" || entry.methods.includes(method as RouteMethod)) &&
      entry.match(pathname) !== null,
  );
}

/**
 * Stops a practising member's write: records what it would have done and answers 409
 * `practice_not_sent`. Returns false (and touches nothing) when the request may run: a read, a
 * route on the short passthrough list, or a path no route serves (that stays a 404).
 */
export async function refusePracticeWrite(params: {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  ctx: AdminBotRouteContext;
  actor: string;
  routes: readonly Route[];
}): Promise<boolean> {
  const { req, res, url, ctx, actor, routes } = params;
  const method = (req.method ?? "GET").toUpperCase();
  if (practicePassesThrough(method, url.pathname) || !routeExists(routes, method, url.pathname)) {
    return false;
  }
  let body: Record<string, unknown> = {};
  const contentType = String(req.headers["content-type"] ?? "");
  // The OpenReview connection contains an API credential, which must never enter a practice log.
  if (
    url.pathname !== "/lab/openreview/connect" &&
    url.pathname !== "/profile/openreview/connect" &&
    (contentType.includes("json") || !contentType)
  ) {
    try {
      body = readRecord(await readJsonOrEmpty(req));
    } catch {
      // Unreadable or too large: still refused, just without a preview of the body.
    }
  }
  const nameOf = (token: string) => {
    const member = ctx.store.getLabMember(token);
    if (!member) {
      return token;
    }
    return member.email ? `${member.name} <${member.email}>` : member.name;
  };
  const preview = practiceRequestPreview(method, url.pathname, body, nameOf);
  const checklistItem = practiceChecklistItem(method, url.pathname, body);
  const background = practiceIsBackground(method, url.pathname);
  ctx.service.recordPracticeBlocked(actor, {
    reason: PRACTICE_NOT_SENT_REASON,
    method,
    path: url.pathname,
    ...(background ? { background: true } : {}),
    ...(checklistItem ? { checklist_item: checklistItem } : {}),
    ...(contentType && !contentType.includes("json") ? { content_type: contentType } : {}),
    would_send: preview,
  });
  sendJson(res, 409, {
    error: {
      code: PRACTICE_NOT_SENT_CODE,
      message: practiceNotSentMessage(preview.recipient_count),
    },
    practice: {
      not_sent: true,
      reason: PRACTICE_NOT_SENT_REASON,
      ...(background ? { background: true } : {}),
      ...(checklistItem ? { checklist_item: checklistItem } : {}),
      would_send: preview,
    },
  });
  return true;
}

function practiceView(
  account: AdminBotPracticeAccount | undefined,
  principal: AdminBotMemberPrincipal,
) {
  const isAdmin = adminBotIsAdminOrAbove(principal.member.privilege_level);
  return {
    enabled: account?.enabled === true,
    allow_self_toggle: account?.allow_self_toggle ?? true,
    // Admins can always switch their own practice; a member only while self-toggle is allowed.
    can_toggle: !principal.impersonator && (isAdmin || (account?.allow_self_toggle ?? true)),
    ...(account ? { updated_at: account.updated_at, updated_by: account.updated_by } : {}),
  };
}

function checklistFor(ctx: AdminBotRouteContext, memberId: string) {
  const log = ctx.service.practiceLog(memberId, Number.POSITIVE_INFINITY);
  const done = new Set(
    log
      .map((event) => event.details?.checklist_item)
      .filter((item): item is string => typeof item === "string"),
  );
  return PRACTICE_CHECKLIST.map((item) => ({ ...item, done: done.has(item.id) }));
}

const LOG_LIMIT = 50;

export const practiceRoutes: readonly Route[] = [
  get(
    "/me/practice",
    memberOnly(({ res, principal, ctx }) => {
      const memberId = principal.member.id;
      // What the member tried; the page's own background writes are in the audit log only.
      const log = ctx.service
        .practiceLog(memberId, Number.POSITIVE_INFINITY)
        .filter((event) => event.details?.background !== true)
        .slice(0, LOG_LIMIT)
        .map((event) => ({
          id: event.id,
          type: event.type,
          timestamp: event.timestamp,
          ...(event.action_id ? { action_id: event.action_id } : {}),
          details: event.details ?? {},
        }));
      sendJson(res, 200, {
        ...practiceView(ctx.service.practiceAccount(memberId), principal),
        checklist: checklistFor(ctx, memberId),
        log,
      });
    }),
  ),
  put(
    "/me/practice",
    memberOnly(async ({ req, res, principal, ctx }) => {
      if (refuseWhileImpersonating(res, principal)) {
        return;
      }
      const body = readRecord(await readJsonOrEmpty(req));
      if (typeof body.enabled !== "boolean") {
        sendJson(res, 400, { error: { message: "enabled must be true or false" } });
        return;
      }
      const memberId = principal.member.id;
      const view = practiceView(ctx.service.practiceAccount(memberId), principal);
      if (!view.can_toggle) {
        sendJson(res, 403, {
          error: {
            code: "practice_self_toggle_off",
            message: "An admin manages practice mode for your account. Ask them to switch it.",
          },
        });
        return;
      }
      const account = ctx.service.setPracticeAccount(
        memberId,
        { enabled: body.enabled },
        principalActor(principal),
      );
      sendJson(res, 200, practiceView(account, principal));
    }),
  ),
  get(
    "/lab/practice-accounts",
    adminSessionOnly(({ res, ctx }) => {
      const accounts = Object.entries(ctx.service.listPracticeAccounts()).map(
        ([memberId, account]) => ({
          member_id: memberId,
          name: ctx.store.getLabMember(memberId)?.name ?? memberId,
          ...account,
        }),
      );
      sendJson(res, 200, { accounts });
    }),
  ),
  put(
    /^\/lab\/members\/([^/]+)\/practice$/u,
    adminSessionOnly(async ({ req, res, principal, params, ctx }) => {
      const memberId = decodeURIComponent(params[1] ?? "");
      if (!ctx.store.getLabMember(memberId)) {
        sendJson(res, 404, { error: { message: "member not found" } });
        return;
      }
      const body = readRecord(await readJsonOrEmpty(req));
      const patch: { enabled?: boolean; allow_self_toggle?: boolean } = {};
      if (typeof body.enabled === "boolean") {
        patch.enabled = body.enabled;
      }
      if (typeof body.allow_self_toggle === "boolean") {
        patch.allow_self_toggle = body.allow_self_toggle;
      }
      if (!Object.keys(patch).length) {
        sendJson(res, 400, {
          error: { message: "send enabled and/or allow_self_toggle as true or false" },
        });
        return;
      }
      const account = ctx.service.setPracticeAccount(memberId, patch, principalActor(principal));
      sendJson(res, 200, { member_id: memberId, ...account });
    }),
  ),
];
