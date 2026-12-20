// POST /papers/{paper_id}/nudge, cut from service.ts so it stays under its file-size ratchet.
//
// Who is asked comes from workflows/papers/paper-author-routing.ts; this module only turns that
// plan into sends. Every author send goes through sendMemberNudge, so the allowlist, the head
// professor rule, the portal notification and the `member_nudge.sent` audit are the same ones every
// other nudge gets. The group email is the one send that does not: sendMemberNudge writes to one
// member per proposal, and the point of the fallback is one message with everybody on it.
import { gogFailedBeforeSending } from "../connectors/mail-send-failure.js";
import type {
  AdminBotActionProposal,
  AdminBotExecutionRequest,
  AdminBotExecutionResult,
  AdminBotLabMember,
  AdminBotMemberNudgeChannel,
  AdminBotMemberNudgeDeliveryOutcome,
  AdminBotMemberNudgeRequest,
  AdminBotMemberNudgeResult,
  AdminBotPaperAuthorLink,
  AdminBotPaperAuthorNudgeRequest,
  AdminBotPaperRecord,
  AdminBotStoredProposal,
} from "../contracts/actions.js";
import { resolveAdminBotControlUiUrl } from "../contracts/control-ui.js";
import {
  renderEmailNudge,
  renderSlackNudge,
  type NudgeLink,
} from "../workflows/nudges/nudge-format.js";
import {
  paperNudgeGroupEmailBody,
  resolvePaperNudgeRouting,
  type PaperNudgePlan,
} from "../workflows/papers/paper-author-routing.js";
import type { AdminBotServiceResponse } from "./service.js";

export type PaperAuthorNudgeGroupSend = {
  action_id?: string;
  outcome: AdminBotMemberNudgeDeliveryOutcome;
  reason?: string;
};

export type PaperAuthorNudgeResult = {
  paper_id: string;
  dry_run: boolean;
  plan: PaperNudgePlan;
  subject: string;
  /** The paper's own AdminBot page, the link under every copy. */
  paper_url: string;
  /** What goes (or would go) out, rendered as the recipient sees it, signed "-- AdminBot". */
  preview: { slack?: string; email?: { subject: string; body: string; body_html: string } };
  /** Live only: one result per channel used, from sendMemberNudge. */
  sent?: Partial<Record<AdminBotMemberNudgeChannel, AdminBotMemberNudgeResult>>;
  /** Live only, and only when the plan is the group email. */
  group_email?: PaperAuthorNudgeGroupSend;
};

export type PaperAuthorNudgeDeps = {
  getPaper: (paperId: string) => AdminBotPaperRecord | undefined;
  listLabMembers: () => AdminBotLabMember[];
  headProfessorMemberId?: string;
  sendMemberNudge: (
    request: AdminBotMemberNudgeRequest,
    link: NudgeLink,
  ) => Promise<AdminBotServiceResponse<AdminBotMemberNudgeResult>>;
  /** sendMemberNudge's sign-off cleaning, with the calling admin's names. */
  cleanMessage: (message: string) => string;
  createProposal: (
    proposal: AdminBotActionProposal,
  ) => AdminBotServiceResponse<AdminBotStoredProposal>;
  execute: (
    actionId: string,
    request: AdminBotExecutionRequest,
  ) => Promise<AdminBotServiceResponse<AdminBotExecutionResult>>;
  recordAudit: (type: string, details: Record<string, unknown>) => void;
};

function failure<T>(status: number, message: string): AdminBotServiceResponse<T> {
  return { ok: false, status, error: { message } };
}

/** The paper's authors in print order; a record from before the picker has names only. */
function authorLinksOf(paper: AdminBotPaperRecord): AdminBotPaperAuthorLink[] {
  if (paper.author_links && paper.author_links.length > 0) {
    return paper.author_links;
  }
  return (paper.authors ?? []).map((name) => ({ name }));
}

function parseChannel(value: unknown): "auto" | AdminBotMemberNudgeChannel | undefined | false {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  return value === "auto" || value === "slack" || value === "email" ? value : false;
}

export async function nudgePaperAuthors(
  deps: PaperAuthorNudgeDeps,
  paperId: string,
  request: AdminBotPaperAuthorNudgeRequest,
): Promise<AdminBotServiceResponse<PaperAuthorNudgeResult>> {
  const raw = typeof request.message === "string" ? request.message.trim() : "";
  // Cleaned here as well as in sendMemberNudge so the preview shows what will actually go out.
  const message = raw ? deps.cleanMessage(raw) : "";
  if (!message) {
    return failure(400, "message is required");
  }
  const channel = parseChannel(request.channel);
  if (channel === false) {
    return failure(400, 'channel must be "auto", "slack" or "email"');
  }
  if (
    request.exclude_member_ids !== undefined &&
    (!Array.isArray(request.exclude_member_ids) ||
      request.exclude_member_ids.some((id) => typeof id !== "string"))
  ) {
    return failure(400, "exclude_member_ids must be a list of member ids");
  }
  if (request.all_eligible !== undefined && typeof request.all_eligible !== "boolean") {
    return failure(400, "all_eligible must be a boolean");
  }
  if (request.all_eligible && request.through_position !== undefined) {
    return failure(400, "Choose all_eligible or through_position, not both");
  }
  const paper = deps.getPaper(paperId);
  if (!paper) {
    return failure(404, "paper not found");
  }
  const plan = resolvePaperNudgeRouting({
    authorLinks: authorLinksOf(paper),
    allEligible: request.all_eligible === true,
    members: new Map(deps.listLabMembers().map((member) => [member.id, member])),
    ...(deps.headProfessorMemberId ? { headProfessorMemberId: deps.headProfessorMemberId } : {}),
    ...(request.exclude_member_ids ? { excludeMemberIds: request.exclude_member_ids } : {}),
    ...(request.through_position !== undefined
      ? { throughPosition: request.through_position }
      : {}),
    ...(channel ? { channel } : {}),
  });
  // Safe by default: anything but an explicit `false` is a preview. The CLI sends false only with
  // --live, and a hand-written request that forgets the field gets the plan, not a send.
  const dryRun = request.dry_run !== false;
  const subject = request.subject?.trim() || `About your paper: ${paper.title}`;
  const title = request.title?.trim() || subject;
  const paperUrl = `${resolveAdminBotControlUiUrl()}/my-work/${encodeURIComponent(paper.id)}`;
  const link: NudgeLink = { url: paperUrl, label: `Open "${paper.title}" in AdminBot` };
  const channels = new Set(
    plan.mode === "authors" ? plan.recipients.map((recipient) => recipient.channel) : ["email"],
  );
  const rendered = {
    title,
    message: plan.mode === "group_email" ? paperNudgeGroupEmailBody(message) : message,
    link,
  };
  const preview: PaperAuthorNudgeResult["preview"] = {
    ...(plan.mode !== "none" && channels.has("slack") ? { slack: renderSlackNudge(rendered) } : {}),
    ...(plan.mode !== "none" && channels.has("email")
      ? { email: { subject, ...renderEmailNudge(rendered) } }
      : {}),
  };
  const base = { paper_id: paper.id, plan, subject, paper_url: paperUrl, preview };
  if (dryRun) {
    return { ok: true, status: 200, payload: { ...base, dry_run: true } };
  }
  if (plan.mode === "none") {
    return failure(422, plan.error);
  }

  if (plan.mode === "authors") {
    const sent: PaperAuthorNudgeResult["sent"] = {};
    for (const via of ["slack", "email"] as const) {
      const ids = plan.recipients
        .filter((recipient) => recipient.channel === via)
        .map((recipient) => recipient.member_id);
      if (ids.length === 0) {
        continue;
      }
      const result = await deps.sendMemberNudge(
        {
          channel: via,
          recipient_member_ids: ids,
          message,
          subject,
          title,
          tab: "myWork",
        },
        link,
      );
      if (!result.ok) {
        return result;
      }
      sent[via] = result.payload;
    }
    return { ok: true, status: 200, payload: { ...base, dry_run: false, sent } };
  }

  const group = plan.group_email;
  const email = renderEmailNudge(rendered);
  const created = deps.createProposal({
    type: "member_nudge.send",
    summary: `Nudge the authors of "${paper.title}" by one group email (all off the nudge list)`,
    target: {
      service: "email",
      channel: "email",
      target: group.to,
      // The first author in print order, the member the reminder-reply pass files the send under.
      recipientMemberId: group.member_ids[0],
      // Everyone on the message, so a reply from a CC'd coauthor is matched too.
      recipientMemberIds: group.member_ids,
      paper_id: paper.id,
    },
    proposed_payload: {
      channel: "email",
      to: group.to,
      ...(group.cc.length > 0 ? { cc: group.cc } : {}),
      subject,
      body: email.body,
      body_html: email.body_html,
    },
    undo_plan: "Send an email follow-up correcting or retracting the message.",
  });
  if (!created.ok) {
    return created;
  }
  const actionId = created.payload.id;
  const executed = await deps.execute(actionId, { dry_run: false });
  const groupSend: PaperAuthorNudgeGroupSend = executed.ok
    ? {
        action_id: actionId,
        outcome: executed.payload.status === "executed" ? "executed" : "not_delivered",
      }
    : {
        action_id: actionId,
        // Same reading as sendMemberNudge: a 502 may have sent unless gog says it never got going.
        outcome:
          executed.status === 502 && !gogFailedBeforeSending(executed.error.message)
            ? "unknown"
            : "failed",
        reason: executed.error.message,
      };
  deps.recordAudit("paper_author_nudge.group_email_sent", {
    paper_id: paper.id,
    action_id: actionId,
    member_ids: group.member_ids,
    recipients: 1 + group.cc.length,
    outcome: groupSend.outcome,
  });
  return {
    ok: true,
    status: 200,
    payload: { ...base, dry_run: false, group_email: groupSend },
  };
}
