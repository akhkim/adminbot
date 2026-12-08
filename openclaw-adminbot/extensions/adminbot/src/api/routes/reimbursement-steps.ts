import type { ReimbursementClaimPatch } from "../../contracts/reimbursement-steps.js";
import type { ReimbursementStepsViewer } from "../../kernel/service.reimbursement-steps.js";
// The step-by-step reimbursement prep (kernel/service.reimbursement-steps.ts).
//
// Members work on their own claims; the service answers 404 for anybody else's. The library
// (approved examples, returned reasons, the finance address) is read by every member, because each
// step shows it, and changed only from an admin's own session: the service token has no business
// choosing which receipts members are told are good.
import type { AdminBotMemberPrincipal } from "../../workflows/identity/auth.js";
import { APPROVED_EXAMPLE_MAX_BYTES } from "../../workflows/reimbursements/approved-examples.js";
import {
  readJson,
  readJsonOrEmpty,
  readRecord,
  sendJson,
  sendServiceResult,
} from "../server.http.js";
import { adminSessionOnly, isPrivileged, memberOnly } from "./guards.js";
import { del, get, post, put, type Route } from "./router.js";

/** A claim can carry pasted hotel-receipt text for every stay; give it room, not unlimited room. */
const CLAIM_BODY_LIMIT_BYTES = 2 * 1024 * 1024;
/** Base64 grows a file by a third; the rest is the title and note. */
const UPLOAD_BODY_LIMIT_BYTES = Math.ceil((APPROVED_EXAMPLE_MAX_BYTES * 4) / 3) + 64 * 1024;

// Route paths are written inline: the OpenAPI generator reads them from the table itself.

function viewer(principal: AdminBotMemberPrincipal): ReimbursementStepsViewer {
  const { member } = principal;
  return {
    memberId: member.id,
    memberName: member.preferred_name || member.name,
    ...(member.email ? { memberEmail: member.email } : {}),
    admin: isPrivileged(principal),
    impersonated: Boolean(principal.impersonator),
  };
}

export const reimbursementStepsRoutes: readonly Route[] = [
  get(
    "/reimbursement-claims",
    memberOnly(({ res, principal, ctx }) => {
      sendServiceResult(res, ctx.service.reimbursementSteps().overview(viewer(principal)));
    }),
  ),
  post(
    "/reimbursement-claims",
    memberOnly(async ({ req, res, principal, ctx }) => {
      await readJsonOrEmpty(req);
      sendServiceResult(res, ctx.service.reimbursementSteps().createClaim(viewer(principal)));
    }),
  ),
  get(
    /^\/reimbursement-claims\/([^/]+)$/u,
    memberOnly(({ res, principal, ctx, params }) => {
      sendServiceResult(res, ctx.service.reimbursementSteps().claim(params[1]!, viewer(principal)));
    }),
  ),
  // PUT carries a partial patch: the UI's authed client speaks GET/POST/PUT/DELETE.
  put(
    /^\/reimbursement-claims\/([^/]+)$/u,
    memberOnly(async ({ req, res, principal, ctx, params }) => {
      const body = readRecord(
        await readJson(req, CLAIM_BODY_LIMIT_BYTES),
      ) as ReimbursementClaimPatch;
      sendServiceResult(
        res,
        ctx.service.reimbursementSteps().updateClaim(params[1]!, body, viewer(principal)),
      );
    }),
  ),
  del(
    /^\/reimbursement-claims\/([^/]+)$/u,
    memberOnly(({ res, principal, ctx, params }) => {
      sendServiceResult(
        res,
        ctx.service.reimbursementSteps().deleteClaim(params[1]!, viewer(principal)),
      );
    }),
  ),
  post(
    /^\/reimbursement-claims\/([^/]+)\/steps\/([^/]+)\/confirm$/u,
    memberOnly(async ({ req, res, principal, ctx, params }) => {
      await readJsonOrEmpty(req);
      sendServiceResult(
        res,
        ctx.service.reimbursementSteps().confirmStep(params[1]!, params[2]!, viewer(principal)),
      );
    }),
  ),
  post(
    /^\/reimbursement-claims\/([^/]+)\/draft-opened$/u,
    memberOnly(async ({ req, res, principal, ctx, params }) => {
      await readJsonOrEmpty(req);
      sendServiceResult(
        res,
        ctx.service.reimbursementSteps().draftOpened(params[1]!, viewer(principal)),
      );
    }),
  ),
  post(
    /^\/reimbursement-claims\/([^/]+)\/submit$/u,
    memberOnly(async ({ req, res, principal, ctx, params }) => {
      await readJsonOrEmpty(req);
      sendServiceResult(
        res,
        ctx.service.reimbursementSteps().submitClaim(params[1]!, viewer(principal)),
      );
    }),
  ),
  post(
    /^\/reimbursement-claims\/([^/]+)\/decision$/u,
    adminSessionOnly(async ({ req, res, principal, ctx, params }) => {
      const body = readRecord(await readJson(req, 8 * 1024)) as {
        decision: "approve" | "return";
        note?: string;
      };
      sendServiceResult(
        res,
        ctx.service
          .reimbursementSteps()
          .decideClaim(params[1]!, body, viewer(principal as AdminBotMemberPrincipal)),
      );
    }),
  ),

  get(
    "/reimbursement-library",
    memberOnly(({ res, ctx }) => {
      sendServiceResult(res, ctx.service.reimbursementSteps().library());
    }),
  ),
  get(
    /^\/reimbursement-library\/examples\/([^/]+)\/file$/u,
    memberOnly(({ res, ctx, params }) => {
      const file = ctx.service.reimbursementSteps().exampleFile(params[1]!);
      if (!file) {
        sendJson(res, 404, { error: { message: "No such example." } });
        return;
      }
      res.statusCode = 200;
      res.setHeader("Content-Type", file.example.content_type);
      // Inline: members look at it beside their own receipt. The name was cleaned on upload.
      res.setHeader("Content-Disposition", `inline; filename="${file.example.filename}"`);
      res.setHeader("Cache-Control", "private, max-age=300");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.end(Buffer.from(file.bytes));
    }),
  ),
  post(
    "/reimbursement-library/examples",
    adminSessionOnly(async ({ req, res, principal, ctx }) => {
      const body = readRecord(await readJson(req, UPLOAD_BODY_LIMIT_BYTES)) as {
        category: string;
        title: string;
        note?: string;
        filename: string;
        content_type: string;
        /** The file, base64. */
        data: string;
      };
      sendServiceResult(
        res,
        ctx.service
          .reimbursementSteps()
          .uploadExample(body, viewer(principal as AdminBotMemberPrincipal)),
      );
    }),
  ),
  del(
    /^\/reimbursement-library\/examples\/([^/]+)$/u,
    adminSessionOnly(({ res, principal, ctx, params }) => {
      sendServiceResult(
        res,
        ctx.service
          .reimbursementSteps()
          .deleteExample(params[1]!, viewer(principal as AdminBotMemberPrincipal)),
      );
    }),
  ),
  post(
    "/reimbursement-library/return-reasons",
    adminSessionOnly(async ({ req, res, principal, ctx }) => {
      const body = readRecord(await readJson(req, 8 * 1024)) as {
        category: string;
        reason: string;
      };
      sendServiceResult(
        res,
        ctx.service
          .reimbursementSteps()
          .addReturnReason(body, viewer(principal as AdminBotMemberPrincipal)),
      );
    }),
  ),
  del(
    /^\/reimbursement-library\/return-reasons\/([^/]+)$/u,
    adminSessionOnly(({ res, principal, ctx, params }) => {
      sendServiceResult(
        res,
        ctx.service
          .reimbursementSteps()
          .deleteReturnReason(params[1]!, viewer(principal as AdminBotMemberPrincipal)),
      );
    }),
  ),
  put(
    "/reimbursement-library/config",
    adminSessionOnly(async ({ req, res, principal, ctx }) => {
      const body = readRecord(await readJson(req, 4 * 1024)) as { finance_email: string };
      sendServiceResult(
        res,
        ctx.service
          .reimbursementSteps()
          .saveConfig(body, viewer(principal as AdminBotMemberPrincipal)),
      );
    }),
  ),
  get(
    "/reimbursement-usage",
    adminSessionOnly(({ res, principal, ctx }) => {
      sendServiceResult(
        res,
        ctx.service.reimbursementSteps().usage(viewer(principal as AdminBotMemberPrincipal)),
      );
    }),
  ),
];
