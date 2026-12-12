// Who may reach a route, declared on the route itself.
//
// Each decorator wraps a handler and runs its check before the body does, so the route table reads
// as method, path, and audience in one line, and a handler cannot forget its own gate. The checks
// are the same functions the remaining inline call sites use, which keeps every refusal's status
// and wording identical whichever way a route states it.
//
// These hide nothing and grant nothing beyond what the principal already is: the principal comes
// from resolvePrincipal in server.ts, and the service re-checks resource ownership itself.
import type { ServerResponse } from "node:http";
import { adminBotIsAdminOrAbove, adminBotIsMaintainer } from "../../contracts/actions.js";
import type { AdminBotMemberPrincipal } from "../../workflows/identity/auth.js";
import { sendJson } from "../server.http.js";
import type { AdminBotPrincipal, AdminBotRouteContext } from "./context.js";
import type { RouteHandler } from "./router.js";

export type GuardDenial = { status: number; message: string };

const MEMBER_SESSION_REQUIRED: GuardDenial = { status: 401, message: "member session required" };

/**
 * A signed-in member, and nobody else: not the service token, not an anonymous visitor.
 *
 * The handler receives the principal already narrowed to the member. `denial` exists because the
 * routes this replaced answered in a few different words and statuses, and clients match on them.
 */
export function memberOnly(
  handler: RouteHandler<AdminBotMemberPrincipal>,
  denial: GuardDenial = MEMBER_SESSION_REQUIRED,
): RouteHandler {
  return (request) => {
    const { principal } = request;
    if (principal.kind !== "member") {
      sendJson(request.res, denial.status, { error: { message: denial.message } });
      return;
    }
    return handler({ ...request, principal });
  };
}

/** An administrator's session, or the service token acting for an operator. */
export function privilegedOnly(handler: RouteHandler): RouteHandler {
  return (request) =>
    requirePrivileged(request.res, request.principal) ? handler(request) : undefined;
}

/** An administrator's own session. The service token is refused: a person has to own the act. */
export function adminSessionOnly(handler: RouteHandler): RouteHandler {
  return (request) =>
    requireMemberPrivileged(request.res, request.principal) ? handler(request) : undefined;
}

export function isPrivileged(principal: AdminBotPrincipal): boolean {
  if (principal.kind === "service") {
    return true;
  }
  if (principal.kind === "anonymous") {
    return false;
  }
  const level = principal.member.privilege_level;
  return adminBotIsAdminOrAbove(level);
}

export function requirePrivileged(res: ServerResponse, principal: AdminBotPrincipal): boolean {
  if (isPrivileged(principal)) {
    return true;
  }
  sendJson(res, 403, { error: { message: "insufficient privileges" } });
  return false;
}

export function requireMemberPrivileged(
  res: ServerResponse,
  principal: AdminBotPrincipal,
): boolean {
  if (principal.kind === "service") {
    sendJson(res, 403, {
      error: {
        message:
          "this action requires an admin or core member session and cannot be performed by the service principal",
      },
    });
    return false;
  }
  return requirePrivileged(res, principal);
}

/**
 * A maintainer, in their own session or with their own API token, never "view as".
 *
 * Maintainers hold the few powers that could seriously break the lab's records or take an account
 * over (moving a sign-in email, re-keying, merging or deleting people, granting privilege). Admins
 * keep everything else. The service principal is refused for the same reason as
 * requireMemberPrivileged: a person has to own these acts.
 */
export function isMaintainerAtKeyboard(principal: AdminBotPrincipal): boolean {
  return (
    principal.kind === "member" &&
    !principal.impersonator &&
    adminBotIsMaintainer(principal.member.privilege_level)
  );
}

export function requireMaintainer(res: ServerResponse, principal: AdminBotPrincipal): boolean {
  if (isMaintainerAtKeyboard(principal)) {
    return true;
  }
  if (principal.kind === "anonymous") {
    sendJson(res, 401, { error: { message: "authentication required" } });
    return false;
  }
  sendJson(res, 403, {
    error: { message: "only a maintainer can do this; ask a maintainer" },
  });
  return false;
}

/**
 * Whether the person at the keyboard is the lab's PI, as `head_professor_member_id` names them.
 *
 * Deliberately not a privilege level: every admin holds the same one, and the rule this guards is
 * that admins do *not* get to decide who joins the lab. A "view as" session is refused even when
 * the member being viewed is the PI -- `principal.member` is then the PI's record, but the hands on
 * the keyboard are an admin's, which is exactly the person this keeps out. With no PI named the
 * answer is no for everyone: an unset setting must not read as "anybody may".
 */
export function isHeadProfessorAtKeyboard(
  ctx: AdminBotRouteContext,
  principal: AdminBotPrincipal,
): boolean {
  // A CLI pilot token is not hands on the keyboard either: deciding who joins (sign-ups, claims)
  // creates an account with a password the token holder chooses, so it stays in the browser.
  if (
    principal.kind !== "member" ||
    principal.impersonator ||
    principal.apiToken?.role === "power_user"
  ) {
    return false;
  }
  const head = ctx.service.headProfessorMemberId();
  return head !== undefined && principal.member.id === head;
}

/**
 * Whether the person at the keyboard may approve or decline somebody new.
 *
 * The PI, plus the members the host names in `ADMINBOT_MEMBER_APPROVER_IDS` (`memberApproverIds`).
 * A named approver must also hold an admin session of their own: the list delegates the PI's
 * decision to a trusted admin, it does not make a member or collaborator an approver. The list is
 * host configuration rather than a setting because any admin can edit settings, and the point of
 * this gate is that admins do not decide who joins unless the operator named them. It grants
 * nothing else the PI holds -- in particular not naming the PI, which stays
 * `isHeadProfessorAtKeyboard`. A "view as" session is refused for the same reason as there.
 */
export function canDecideNewMembers(
  ctx: AdminBotRouteContext,
  principal: AdminBotPrincipal,
): boolean {
  if (isHeadProfessorAtKeyboard(ctx, principal)) {
    return true;
  }
  if (principal.kind !== "member" || principal.impersonator || !isPrivileged(principal)) {
    return false;
  }
  return ctx.memberApproverIds.includes(principal.member.id);
}

/** Approving or declining somebody new: the PI's call, or a named approver's. */
export function requireNewMemberDecider(
  res: ServerResponse,
  ctx: AdminBotRouteContext,
  principal: AdminBotPrincipal,
): boolean {
  if (canDecideNewMembers(ctx, principal)) {
    return true;
  }
  sendJson(res, 403, {
    error: {
      message: "only the PI or a named member approver can approve or decline a new member",
    },
  });
  return false;
}

/**
 * Whether the person at the keyboard is a PI approver the host names in `ADMINBOT_PI_APPROVER_IDS`
 * (`piApproverIds`): an admin, in their own session, who may approve publication and mark paper
 * feedback reviewed alongside the PI. Same terms as `canDecideNewMembers`, and a separate list
 * because sharing the PI's paper review is not deciding who joins. The PI herself is checked where
 * the slot is written (kernel/service.pi-review.ts); this answers only for the people named next to
 * her, and grants nothing else she holds.
 */
export function canGivePiReview(ctx: AdminBotRouteContext, principal: AdminBotPrincipal): boolean {
  if (principal.kind !== "member" || principal.impersonator || !isPrivileged(principal)) {
    return false;
  }
  return ctx.piApproverIds.includes(principal.member.id);
}

export function principalActor(principal: AdminBotPrincipal): string {
  if (principal.kind === "service") {
    return "service";
  }
  if (principal.kind === "anonymous") {
    return "anonymous";
  }
  return principal.impersonator?.id ?? principal.member.id;
}

export function approverIdentityFor(
  principal: AdminBotPrincipal,
): { approver_role: string; approver_id: string } | undefined {
  // Only a member principal names a person: the shared service principal is anonymous by
  // construction, and the anonymous reimbursement principal has no account at all.
  if (principal.kind !== "member") {
    return undefined;
  }
  return {
    // Approval policies name "admin" for anyone admin-or-above; approver_id still says who.
    approver_role: adminBotIsMaintainer(principal.member.privilege_level)
      ? "admin"
      : principal.member.privilege_level,
    approver_id: principal.member.id,
  };
}
