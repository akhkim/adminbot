// Carrying out an approved `lab_member.intake` or `lab_member.offboard`, and telling the RA List
// comment it came from how it went.
//
// Neither type does anything new. An intake is the Members page's Add row (sheet row, roster
// record, Member Type grants, onboarding guide) followed by the profile fields the applicant typed
// into the form; an offboard is the Member Type change to alumni that the Edit member form makes.
// What is new is only who asked (a CLI call or a comment on the sheet) and that the decision is an
// admin's click on the proposal, so the run happens as that admin, exactly as their own click on
// the Members page would.
import type {
  AdminBotAuthSession,
  AdminBotSettings,
  AdminBotStoredProposal,
} from "../contracts/actions.js";
import { adminBotIsAdminOrAbove } from "../contracts/actions.js";
import type { AdminBotExecutorOutcome } from "../kernel/service.js";
import type { DriveCommentsClient } from "../connectors/gog-drive-comments.js";
import type { AdminBotMemberPrincipal } from "../workflows/identity/auth.js";
import { onboardNewMember } from "./server.member-onboarding.js";
import { addMemberSheetRow } from "./server.member-sheet.js";
import type { AdminBotRouteContext } from "./routes/context.js";
import { saveLabMemberAsAdmin } from "./routes/members.js";
import { memberOnboardingDeps } from "./routes/onboarding.js";

/** Where a request came from, carried on the proposal so the run can answer it. */
export type RaListRequestSource = {
  sheet_id?: string;
  sheet_row?: number;
  comment_id?: string;
};

/** The profile fields an intake fills after the Add row, by the member record's own names. */
export const RA_LIST_PROFILE_FIELDS = [
  "preferred_name",
  "personal_website",
  "scholar_url",
  "github_url",
  "cv_url",
  "current_city",
  "research_topics",
  "hours_per_week",
] as const;

export type RaListIntakePayload = {
  name: string;
  email: string;
  member_type: string;
  profile: Partial<Record<(typeof RA_LIST_PROFILE_FIELDS)[number], unknown>>;
  source: RaListRequestSource;
};

export type RaListOffboardPayload = {
  member_id: string;
  member_name: string;
  source: RaListRequestSource;
};

export function raListIntakeEnabled(settings: AdminBotSettings | undefined): boolean {
  return settings?.ra_list_intake_enabled === true;
}

/**
 * The admin who approved the proposal, as the principal the run happens under. Undefined when the
 * approver is gone or no longer an admin: a decision on stale authority waits for a fresh one.
 */
function approvingAdmin(
  ctx: AdminBotRouteContext,
  proposal: AdminBotStoredProposal,
): { principal: AdminBotMemberPrincipal; approver_role: string; approver_id: string } | undefined {
  const approval = proposal.approvals.at(-1);
  const admin = approval?.approver_id ? ctx.store.getLabMember(approval.approver_id) : undefined;
  if (!approval || !admin || !adminBotIsAdminOrAbove(admin.privilege_level)) {
    return undefined;
  }
  // No session exists for an executor run; an already-expired stand-in cannot pass for a login.
  const session: AdminBotAuthSession = {
    token_hash: "",
    member_id: admin.id,
    created_at: proposal.updated_at,
    expires_at: proposal.updated_at,
    last_seen_at: proposal.updated_at,
  };
  return {
    principal: { kind: "member", member: admin, session },
    approver_role: approval.approver_role,
    approver_id: admin.id,
  };
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function sourceOf(payload: Record<string, unknown>): RaListRequestSource {
  const source = record(payload.source);
  return {
    ...(typeof source.sheet_id === "string" ? { sheet_id: source.sheet_id } : {}),
    ...(typeof source.sheet_row === "number" ? { sheet_row: source.sheet_row } : {}),
    ...(typeof source.comment_id === "string" ? { comment_id: source.comment_id } : {}),
  };
}

function errorMessage(body: unknown): string {
  const error = record(record(body).error);
  return typeof error.message === "string" ? error.message : "the change was refused";
}

async function runIntake(
  ctx: AdminBotRouteContext,
  proposal: AdminBotStoredProposal,
  payload: Record<string, unknown>,
): Promise<{ ok: true; member_id: string; note?: string } | { ok: false; reason: string }> {
  const admin = approvingAdmin(ctx, proposal);
  if (!admin) return { ok: false, reason: "the approving admin is no longer an admin" };
  if (!ctx.memberSheet) {
    return { ok: false, reason: "no member spreadsheet is configured (ADMINBOT_MEMBER_SHEET_ID)" };
  }
  const name = typeof payload.name === "string" ? payload.name : "";
  const email = typeof payload.email === "string" ? payload.email : "";
  const memberType = typeof payload.member_type === "string" ? payload.member_type : "";
  const approver = { approver_role: admin.approver_role, approver_id: admin.approver_id };
  const added = await addMemberSheetRow(
    ctx.service,
    ctx.memberSheet,
    { name, email, member_type: memberType },
    approver,
    admin.approver_id,
    (input) =>
      onboardNewMember(memberOnboardingDeps(ctx, admin.principal, approver), input, {
        origin: { source: "admin", actor: admin.approver_id },
        guide: "send",
        skipSheet: "the row was just added to the sheet",
      }),
  );
  if ("error" in added) return { ok: false, reason: added.error.message };
  if (added.member.status === "failed") return { ok: false, reason: added.member.reason };
  // The profile is a second save so the Add row stays the Members page's own; a refused profile
  // field leaves a member who is onboarded but has a bare profile, which the reply says.
  const profile = record(payload.profile);
  const fields = Object.fromEntries(
    RA_LIST_PROFILE_FIELDS.filter((field) => profile[field] !== undefined).map((field) => [
      field,
      profile[field],
    ]),
  );
  if (Object.keys(fields).length === 0) return { ok: true, member_id: added.member_id };
  const saved = await saveLabMemberAsAdmin(ctx, admin.principal, added.member_id, fields);
  return saved.status < 400
    ? { ok: true, member_id: added.member_id }
    : {
        ok: true,
        member_id: added.member_id,
        note: `profile not filled: ${errorMessage(saved.body)}`,
      };
}

async function runOffboard(
  ctx: AdminBotRouteContext,
  proposal: AdminBotStoredProposal,
  payload: Record<string, unknown>,
): Promise<{ ok: true; member_id: string } | { ok: false; reason: string }> {
  const admin = approvingAdmin(ctx, proposal);
  if (!admin) return { ok: false, reason: "the approving admin is no longer an admin" };
  const memberId = typeof payload.member_id === "string" ? payload.member_id : "";
  if (!ctx.store.getLabMember(memberId)) {
    return { ok: false, reason: `member ${memberId || "(none)"} no longer exists` };
  }
  const saved = await saveLabMemberAsAdmin(ctx, admin.principal, memberId, {
    member_type: "alumni",
  });
  return saved.status < 400
    ? { ok: true, member_id: memberId }
    : { ok: false, reason: errorMessage(saved.body) };
}

/**
 * The reply under the comment, when the lab has replies on. Never throws: the member change has
 * already happened, and a reply that could not be posted is reported on the outcome instead.
 */
async function answerComment(
  ctx: AdminBotRouteContext,
  comments: DriveCommentsClient | undefined,
  source: RaListRequestSource,
  ok: boolean,
  text: string,
): Promise<Record<string, string>> {
  const settings = ctx.store.getSettings();
  if (!source.comment_id || settings?.ra_list_comment_replies_enabled !== true) return {};
  const fileId = source.sheet_id ?? settings.applicant_sheet_id;
  if (!comments || !fileId) return { comment_reply: "skipped: no Drive comments client" };
  try {
    const resolve = ok && settings.ra_list_resolve_comments === true;
    const reply = await comments.reply(fileId, source.comment_id, text, resolve);
    return { comment_reply: reply.reply_id || "posted", comment_resolved: String(resolve) };
  } catch (error) {
    return {
      comment_reply: `failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/** The executor arm for both types; anything else is not handled here. */
export async function executeRaListProposal(
  deps: { ctx: AdminBotRouteContext; comments?: DriveCommentsClient },
  proposal: AdminBotStoredProposal,
): Promise<AdminBotExecutorOutcome> {
  const payload = record(proposal.proposed_payload);
  const source = sourceOf(payload);
  if (proposal.type === "lab_member.intake") {
    const result = await runIntake(deps.ctx, proposal, payload);
    const who = typeof payload.name === "string" ? payload.name : "applicant";
    const text = result.ok
      ? `done: ${who} onboarded as ${String(payload.member_type)} (${result.member_id})${result.note ? `; ${result.note}` : ""}`
      : `failed: ${result.reason}`;
    const replied = await answerComment(deps.ctx, deps.comments, source, result.ok, text);
    return result.ok
      ? { handled: true, delivered: true, artifacts: { member_id: result.member_id, ...replied } }
      : { handled: true, delivered: false, reason: result.reason, artifacts: replied };
  }
  if (proposal.type === "lab_member.offboard") {
    const result = await runOffboard(deps.ctx, proposal, payload);
    const who = typeof payload.member_name === "string" ? payload.member_name : "member";
    const text = result.ok ? `done: ${who} moved to alumni` : `failed: ${result.reason}`;
    const replied = await answerComment(deps.ctx, deps.comments, source, result.ok, text);
    return result.ok
      ? { handled: true, delivered: true, artifacts: { member_id: result.member_id, ...replied } }
      : { handled: true, delivered: false, reason: result.reason, artifacts: replied };
  }
  return { handled: false };
}
