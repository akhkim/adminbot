// Onboarding and offboarding requested from the RA List or the CLI.
//
// Every route here only *prepares*: it reads the RA List (Settings > applicant sheet) and files a
// `lab_member.intake` or `lab_member.offboard` proposal with the row's values on it. Nothing
// changes until an admin approves that proposal in the browser -- the governance routes keep every
// `lab_member.*` approval away from CLI tokens -- and the run then happens as that admin
// (api/server.ra-list-intake.ts), replying on the sheet comment when the lab has replies on.
//
// All of it is off until Settings turns `ra_list_intake_enabled` on; nothing here runs by itself.
import type { AdminBotLabMember, AdminBotMemberType } from "../../contracts/actions.js";
import { adminBotMemberTypes } from "../../contracts/actions.js";
import type { DriveComment } from "../../connectors/gog-drive-comments.js";
import {
  parseRaListCommentIntent,
  raListApplicantAt,
  raListApplicants,
  raListCommentRow,
  type RaListApplicant,
  type RaListCommentIntent,
} from "../../workflows/members/ra-list-intake.js";
import { onboardingGrantsAdmin } from "../server.member-onboarding.js";
import { readJsonOrEmpty, sendJson, sendServiceResult } from "../server.http.js";
import {
  raListIntakeEnabled,
  RA_LIST_PROFILE_FIELDS,
  type RaListIntakePayload,
  type RaListOffboardPayload,
  type RaListRequestSource,
} from "../server.ra-list-intake.js";
import type { AdminBotRouteContext } from "./context.js";
import { adminSessionOnly, principalActor } from "./guards.js";
import { get, post, type Route } from "./router.js";

type Refusal = { status: number; message: string };

function refuse(res: Parameters<typeof sendJson>[0], refusal: Refusal): void {
  sendJson(res, refusal.status, { error: { message: refusal.message } });
}

/** The sheet and the Google client, or why the RA List cannot be used right now. */
function raListSetup(
  ctx: AdminBotRouteContext,
): { sheetId: string; google: NonNullable<AdminBotRouteContext["raListGoogle"]> } | Refusal {
  const settings = ctx.store.getSettings();
  if (!raListIntakeEnabled(settings)) {
    return { status: 409, message: "RA List intake is off; turn it on in Settings" };
  }
  const sheetId = settings?.applicant_sheet_id?.trim();
  if (!sheetId) {
    return { status: 409, message: "no RA List is set; set the applicant sheet in Settings" };
  }
  if (!ctx.raListGoogle) {
    return { status: 503, message: "this deployment cannot reach Google for the RA List" };
  }
  return { sheetId, google: ctx.raListGoogle };
}

function memberByEmail(ctx: AdminBotRouteContext, email: string): AdminBotLabMember | undefined {
  const wanted = email.trim().toLowerCase();
  return ctx.store
    .listLabMembers()
    .find(
      (member) =>
        member.email?.trim().toLowerCase() === wanted ||
        member.correspondence_email?.trim().toLowerCase() === wanted,
    );
}

/** A Member Type an intake may set: a real one, and never one that hands out admin rights. */
function intakeMemberType(value: unknown): AdminBotMemberType | Refusal {
  const type = typeof value === "string" ? value.trim() : "";
  if (!(adminBotMemberTypes as readonly string[]).includes(type)) {
    return { status: 400, message: `member_type must be one of: ${adminBotMemberTypes.join(", ")}` };
  }
  if (type === "alumni") {
    return { status: 400, message: "an applicant cannot be onboarded as alumni" };
  }
  if (onboardingGrantsAdmin({ id: "new", name: "new", member_type: type })) {
    return { status: 403, message: "admin rights are granted on the Members page, not here" };
  }
  return type as AdminBotMemberType;
}

function readRange(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function fileIntake(
  ctx: AdminBotRouteContext,
  actor: string,
  applicant: RaListApplicant,
  memberType: AdminBotMemberType,
  source: RaListRequestSource,
) {
  const existing = memberByEmail(ctx, applicant.email);
  if (existing) {
    return {
      ok: false as const,
      status: 409,
      error: { message: `${applicant.email} is already a lab member (${existing.name || existing.id})` },
    };
  }
  const profile = Object.fromEntries(
    RA_LIST_PROFILE_FIELDS.filter((field) => applicant[field] !== undefined).map((field) => [
      field,
      applicant[field],
    ]),
  );
  const payload: RaListIntakePayload = {
    name: applicant.name,
    email: applicant.email,
    member_type: memberType,
    profile,
    source,
  };
  return ctx.service.createProposal({
    type: "lab_member.intake",
    summary: `Onboard ${applicant.name} <${applicant.email}> as ${memberType} from RA List row ${applicant.sheet_row}`,
    target: { service: "adminbot", channel: "roster", target: applicant.email },
    proposed_payload: payload,
    rationale: `requested by ${actor}${source.comment_id ? " from an RA List comment" : ""}`,
    undo_plan: "Change the member's Member Type, or delete the member from the Members page.",
  });
}

function fileOffboard(
  ctx: AdminBotRouteContext,
  actor: string,
  member: AdminBotLabMember,
  source: RaListRequestSource,
) {
  if (member.member_type === "alumni") {
    return { ok: false as const, status: 409, error: { message: `${member.name} is already alumni` } };
  }
  const payload: RaListOffboardPayload = {
    member_id: member.id,
    member_name: member.name,
    source,
  };
  return ctx.service.createProposal({
    type: "lab_member.offboard",
    summary: `Offboard ${member.name} (${member.member_type ?? "no type"} → alumni)`,
    target: { service: "adminbot", channel: "roster", target: member.id },
    proposed_payload: payload,
    rationale: `requested by ${actor}${source.comment_id ? " from an RA List comment" : ""}`,
    undo_plan: `Set ${member.name}'s Member Type back to ${member.member_type ?? "their old type"}.`,
  });
}

/** One open comment, with what AdminBot reads it as. */
function describeComment(comment: DriveComment) {
  const intent: RaListCommentIntent | undefined = parseRaListCommentIntent(comment.content);
  const row = raListCommentRow(comment.anchor);
  return {
    id: comment.id,
    author: comment.author,
    created_at: comment.created_at,
    content: comment.content,
    ...(comment.quoted ? { quoted: comment.quoted } : {}),
    ...(row ? { sheet_row: row } : {}),
    ...(intent ? { intent } : {}),
  };
}

export const raListIntakeRoutes: readonly Route[] = [
  // The applicants on the RA List, as AdminBot reads them: what an intake would prefill.
  get(
    "/membership/ra-list/rows",
    adminSessionOnly(async ({ res, url, ctx }) => {
      const setup = raListSetup(ctx);
      if ("status" in setup) return refuse(res, setup);
      try {
        const rows = await setup.google.readRows(
          setup.sheetId,
          readRange(url.searchParams.get("range")),
        );
        const applicants = raListApplicants(rows).map((applicant) => {
          const member = memberByEmail(ctx, applicant.email);
          return member ? { ...applicant, member_id: member.id } : applicant;
        });
        sendJson(res, 200, { applicants });
      } catch (error) {
        refuse(res, { status: 502, message: `could not read the RA List: ${String(error)}` });
      }
    }),
  ),
  // The open comments on the RA List, each with the request AdminBot reads in it (if any).
  get(
    "/membership/ra-list/comments",
    adminSessionOnly(async ({ res, ctx }) => {
      const setup = raListSetup(ctx);
      if ("status" in setup) return refuse(res, setup);
      try {
        const comments = await setup.google.comments.listOpen(setup.sheetId);
        sendJson(res, 200, { comments: comments.map(describeComment) });
      } catch (error) {
        refuse(res, { status: 502, message: `could not read RA List comments: ${String(error)}` });
      }
    }),
  ),
  // Files an onboarding for one RA List row, for an admin to approve. With `comment_id` the row
  // and Member Type come from that comment unless given, and the result is replied there.
  post(
    "/membership/ra-list/intake",
    adminSessionOnly(async ({ req, res, ctx, principal }) => {
      const setup = raListSetup(ctx);
      if ("status" in setup) return refuse(res, setup);
      const body = (await readJsonOrEmpty(req)) as Record<string, unknown>;
      const commentId = typeof body.comment_id === "string" ? body.comment_id.trim() : "";
      let sheetRow = typeof body.sheet_row === "number" ? body.sheet_row : undefined;
      let requestedType: string | undefined =
        typeof body.member_type === "string" ? body.member_type : undefined;
      try {
        if (commentId) {
          const comment = (await setup.google.comments.listOpen(setup.sheetId)).find(
            (entry) => entry.id === commentId,
          );
          if (!comment) return refuse(res, { status: 404, message: "no open comment with that id" });
          const intent = parseRaListCommentIntent(comment.content);
          if (intent?.kind === "offboard") {
            return refuse(res, {
              status: 400,
              message: "that comment asks to offboard; use POST /membership/offboard",
            });
          }
          requestedType ??= intent?.member_type;
          sheetRow ??= raListCommentRow(comment.anchor);
        }
        if (!sheetRow) {
          return refuse(res, { status: 400, message: "sheet_row is required" });
        }
        const memberType = intakeMemberType(requestedType);
        if (typeof memberType !== "string") return refuse(res, memberType);
        const range = typeof body.range === "string" ? body.range : undefined;
        const rows = await setup.google.readRows(setup.sheetId, readRange(range));
        const read = raListApplicantAt(rows, sheetRow);
        if (!read.ok) return refuse(res, { status: 400, message: read.reason });
        const filed = fileIntake(ctx, principalActor(principal), read.applicant, memberType, {
          sheet_id: setup.sheetId,
          sheet_row: sheetRow,
          ...(commentId ? { comment_id: commentId } : {}),
        });
        sendServiceResult(res, filed);
      } catch (error) {
        refuse(res, { status: 502, message: `could not read the RA List: ${String(error)}` });
      }
    }),
  ),
  // Files an offboarding (Member Type → alumni) for an admin to approve, by member id, or by the
  // RA List comment whose row names the person.
  post(
    "/membership/offboard",
    adminSessionOnly(async ({ req, res, ctx, principal }) => {
      const settings = ctx.store.getSettings();
      if (!raListIntakeEnabled(settings)) {
        return refuse(res, { status: 409, message: "RA List intake is off; turn it on in Settings" });
      }
      const body = (await readJsonOrEmpty(req)) as Record<string, unknown>;
      const commentId = typeof body.comment_id === "string" ? body.comment_id.trim() : "";
      let member =
        typeof body.member_id === "string" ? ctx.store.getLabMember(body.member_id) : undefined;
      let source: RaListRequestSource = {};
      if (commentId) {
        const setup = raListSetup(ctx);
        if ("status" in setup) return refuse(res, setup);
        try {
          const comment = (await setup.google.comments.listOpen(setup.sheetId)).find(
            (entry) => entry.id === commentId,
          );
          if (!comment) return refuse(res, { status: 404, message: "no open comment with that id" });
          source = { sheet_id: setup.sheetId, comment_id: commentId };
          const row = raListCommentRow(comment.anchor);
          if (!member && row) {
            const read = raListApplicantAt(await setup.google.readRows(setup.sheetId), row);
            if (read.ok) member = memberByEmail(ctx, read.applicant.email);
          }
        } catch (error) {
          return refuse(res, { status: 502, message: `could not read the RA List: ${String(error)}` });
        }
      }
      if (!member) {
        return refuse(res, { status: 404, message: "member_id does not name a lab member" });
      }
      sendServiceResult(res, fileOffboard(ctx, principalActor(principal), member, source));
    }),
  ),
];
