// Reply to Slack in place: AdminBot's DM with a member, and an answer to it, from the member page.
//
// The client names a member, never a Slack id or a channel. The reply goes to that member's own
// `slack_user_id`, optionally into a thread that must be one of the messages just read from the DM.
// The send is a `slack.send_message` proposal approved by the admin who confirmed it, the same
// gate and audit trail every other AdminBot Slack message goes through.
import type { SlackConversation } from "../../connectors/slack-conversations.js";
import type { AdminBotLabMember } from "../../contracts/actions.js";
import { readJson, readRecord, sendJson } from "../server.http.js";
import { approveAndExecute } from "../server.member-sheet.js";
import type { AdminBotRouteContext } from "./context.js";
import { adminSessionOnly, approverIdentityFor } from "./guards.js";
import { get, post, type Route } from "./router.js";

const CACHE_TTL_MS = 60_000;
const MAX_TEXT_CHARS = 4_000;

type CacheEntry = { at: number; conversation: SlackConversation };
const caches = new WeakMap<object, Map<string, CacheEntry>>();

class SlackUnavailableError extends Error {
  constructor() {
    super("Slack reading is not configured on this server.");
  }
}

function cacheFor(ctx: AdminBotRouteContext): Map<string, CacheEntry> {
  let cache = caches.get(ctx.service);
  if (!cache) {
    cache = new Map();
    caches.set(ctx.service, cache);
  }
  return cache;
}

function slackUserIdOf(member: AdminBotLabMember): string {
  return (member as { slack_user_id?: string }).slack_user_id?.trim() ?? "";
}

async function memberConversation(
  ctx: AdminBotRouteContext,
  member: AdminBotLabMember,
  fresh = false,
): Promise<SlackConversation> {
  const read = ctx.readSlackConversation;
  if (!read) {
    throw new SlackUnavailableError();
  }
  const slackUserId = slackUserIdOf(member);
  if (!slackUserId) {
    throw new Error("This member has no Slack account on record.");
  }
  const cache = cacheFor(ctx);
  const hit = cache.get(member.id);
  if (!fresh && hit && Date.now() - hit.at < CACHE_TTL_MS) {
    return hit.conversation;
  }
  const conversation = await read(slackUserId);
  cache.set(member.id, { at: Date.now(), conversation });
  return conversation;
}

function errorStatus(error: unknown): number {
  return error instanceof SlackUnavailableError ? 503 : 502;
}

export const slackConversationRoutes: readonly Route[] = [
  get(
    "/slack/conversations",
    adminSessionOnly(async ({ res, url, ctx }) => {
      const memberId = url.searchParams.get("member")?.trim() ?? "";
      const member = memberId ? ctx.store.getLabMember(memberId) : undefined;
      if (!member) {
        sendJson(res, 404, { error: { message: "Member not found." } });
        return;
      }
      if (!slackUserIdOf(member)) {
        sendJson(res, 200, { member_id: member.id, slack_user_id: null, messages: [] });
        return;
      }
      try {
        const conversation = await memberConversation(
          ctx,
          member,
          url.searchParams.get("fresh") === "1",
        );
        sendJson(res, 200, {
          member_id: member.id,
          slack_user_id: slackUserIdOf(member),
          messages: conversation.messages,
        });
      } catch (error) {
        sendJson(res, errorStatus(error), {
          error: { message: error instanceof Error ? error.message : "Slack could not be read." },
        });
      }
    }),
  ),
  post(
    "/slack/conversations/reply",
    adminSessionOnly(async ({ req, res, ctx, principal }) => {
      const body = readRecord(await readJson(req));
      const memberId = typeof body.member_id === "string" ? body.member_id.trim() : "";
      const text = typeof body.text === "string" ? body.text.trim() : "";
      const threadTs = typeof body.thread_ts === "string" ? body.thread_ts.trim() : "";
      const member = memberId ? ctx.store.getLabMember(memberId) : undefined;
      if (!member) {
        sendJson(res, 404, { error: { message: "Member not found." } });
        return;
      }
      const slackUserId = slackUserIdOf(member);
      if (!slackUserId) {
        sendJson(res, 400, { error: { message: "This member has no Slack account on record." } });
        return;
      }
      if (!text) {
        sendJson(res, 400, { error: { message: "Write the message first." } });
        return;
      }
      if (text.length > MAX_TEXT_CHARS) {
        sendJson(res, 400, {
          error: { message: `Keep the message under ${MAX_TEXT_CHARS} characters.` },
        });
        return;
      }
      if (threadTs) {
        // A thread must be one this admin just saw in the DM, so a reply cannot be steered into
        // some other conversation by naming its timestamp.
        try {
          const conversation = await memberConversation(ctx, member);
          if (!conversation.messages.some((message) => message.ts === threadTs)) {
            sendJson(res, 400, {
              error: { message: "That thread is not in this member's recent messages." },
            });
            return;
          }
        } catch (error) {
          sendJson(res, errorStatus(error), {
            error: { message: error instanceof Error ? error.message : "Slack could not be read." },
          });
          return;
        }
      }
      const approver = approverIdentityFor(principal);
      if (!approver || approver.approver_role !== "admin") {
        sendJson(res, 403, { error: { message: "Only an admin can send a message." } });
        return;
      }
      const target = `user:${slackUserId}`;
      const filed = ctx.service.createProposal({
        type: "slack.send_message",
        risk_tier: "T3",
        summary: `Send Slack message to ${member.name}`,
        target: {
          service: "slack",
          channel: "slack",
          target,
          recipientName: member.name,
          member_id: member.id,
          ...(threadTs ? { threadTs } : {}),
        },
        evidence: [{ source: "adminbot", id: `lab_member:${member.id}` }],
        proposed_payload: {
          tool: "message",
          action: "send",
          channel: "slack",
          target,
          message: text,
          ...(threadTs ? { threadTs } : {}),
        },
        undo_plan:
          "Send a follow-up correction in Slack, or delete the message if workspace policy allows it.",
      });
      if (!filed.ok) {
        sendJson(res, filed.status, { error: filed.error });
        return;
      }
      const ran = await approveAndExecute(
        ctx.service,
        filed.payload,
        approver,
        "approved by the admin who confirmed the message",
      );
      cacheFor(ctx).delete(member.id);
      sendJson(res, ran.ok ? 200 : 502, {
        action: ctx.service.getProposal(filed.payload.id) ?? filed.payload,
        execution: ran.ok ? { status: "executed" } : { status: "not_executed", reason: ran.reason },
      });
    }),
  ),
];
