// Reply to email in place: the threads AdminBot exchanged with a member, and an answer to one of
// them, from the member page or an Email Review row.
//
// The client never names an address. It names a member (or a held Email Review item) and a thread;
// the server reads the thread, works out who the reply goes to, and refuses a member thread whose
// other side is not one of that member's addresses. The send itself is an `email.reply` proposal
// approved by the admin who confirmed it, so it lands in the audit log like any other mail.
import type { MailThread } from "../../connectors/gmail-threads.js";
import { replyCounterparty } from "../../connectors/gmail-threads.js";
import type { AdminBotLabMember } from "../../contracts/actions.js";
import { memberAddresses } from "../../workflows/calendar/standing-meetings.js";
import { readJson, readRecord, sendJson } from "../server.http.js";
import { approveAndExecute } from "../server.member-sheet.js";
import type { AdminBotRouteContext } from "./context.js";
import { adminSessionOnly, approverIdentityFor } from "./guards.js";
import { get, post, type Route } from "./router.js";

const CACHE_TTL_MS = 60_000;
const MAX_BODY_CHARS = 10_000;

type CacheEntry = { at: number; threads: MailThread[] };
const caches = new WeakMap<object, Map<string, CacheEntry>>();

function cacheFor(ctx: AdminBotRouteContext): Map<string, CacheEntry> {
  let cache = caches.get(ctx.service);
  if (!cache) {
    cache = new Map();
    caches.set(ctx.service, cache);
  }
  return cache;
}

/** The member's threads, from a 60-second cache so a revisit and the reply check share one read. */
async function memberThreads(
  ctx: AdminBotRouteContext,
  member: AdminBotLabMember,
  fresh = false,
): Promise<MailThread[]> {
  const read = ctx.readMailThreads;
  if (!read) {
    throw new MailUnavailableError();
  }
  const cache = cacheFor(ctx);
  const hit = cache.get(member.id);
  if (!fresh && hit && Date.now() - hit.at < CACHE_TTL_MS) {
    return hit.threads;
  }
  const threads = await read(memberAddresses(member));
  cache.set(member.id, { at: Date.now(), threads });
  return threads;
}

class MailUnavailableError extends Error {
  constructor() {
    super("Mail reading is not configured on this server.");
  }
}

function replySubject(subject: string | undefined): string {
  const base = (subject ?? "").trim() || "(no subject)";
  return /^re:/iu.test(base) ? base : `Re: ${base}`;
}

function bareAddress(value: string): string {
  const angled = /<([^>]+)>/u.exec(value)?.[1];
  return (angled ?? value).trim().toLowerCase();
}

type PlannedReply = {
  to: string;
  subject: string;
  reply_to_message_id: string;
  thread_id: string;
  member_id?: string;
  email_review_id?: string;
};

export const mailThreadRoutes: readonly Route[] = [
  get(
    "/email/threads",
    adminSessionOnly(async ({ res, url, ctx }) => {
      const memberId = url.searchParams.get("member")?.trim() ?? "";
      const member = memberId ? ctx.store.getLabMember(memberId) : undefined;
      if (!member) {
        sendJson(res, 404, { error: { message: "Member not found." } });
        return;
      }
      try {
        const threads = await memberThreads(ctx, member, url.searchParams.get("fresh") === "1");
        sendJson(res, 200, {
          member_id: member.id,
          // A copy per thread: `threads` is the cached list, which must not carry reply_to.
          threads: threads.map((thread) =>
            Object.assign({}, thread, { reply_to: replyCounterparty(thread) ?? null }),
          ),
        });
      } catch (error) {
        sendJson(res, error instanceof MailUnavailableError ? 503 : 502, {
          error: { message: error instanceof Error ? error.message : "Mail could not be read." },
        });
      }
    }),
  ),
  post(
    "/email/threads/reply",
    adminSessionOnly(async ({ req, res, ctx, principal }) => {
      const body = readRecord(await readJson(req));
      const text = typeof body.body === "string" ? body.body.trim() : "";
      const preview = body.preview === true;
      if (!preview && !text) {
        sendJson(res, 400, { error: { message: "Write the reply first." } });
        return;
      }
      if (text.length > MAX_BODY_CHARS) {
        sendJson(res, 400, {
          error: { message: `Keep the reply under ${MAX_BODY_CHARS} characters.` },
        });
        return;
      }
      let planned: PlannedReply;
      try {
        planned = await planReply(ctx, body);
      } catch (error) {
        const status = error instanceof MailUnavailableError ? 503 : 400;
        sendJson(res, status, {
          error: {
            message: error instanceof Error ? error.message : "The reply could not be planned.",
          },
        });
        return;
      }
      // The confirmation the UI shows names this recipient, which the server chose.
      if (preview) {
        sendJson(res, 200, { preview: planned });
        return;
      }
      const approver = approverIdentityFor(principal);
      if (!approver || approver.approver_role !== "admin") {
        sendJson(res, 403, { error: { message: "Only an admin can send a reply." } });
        return;
      }
      const filed = ctx.service.createProposal({
        type: "email.reply",
        risk_tier: "T3",
        summary: `Reply to ${planned.to}: ${planned.subject}`,
        target: {
          service: "gmail",
          thread_id: planned.thread_id,
          to: planned.to,
          ...(planned.member_id ? { member_id: planned.member_id } : {}),
          ...(planned.email_review_id ? { email_review_id: planned.email_review_id } : {}),
        },
        evidence: [{ source: "gmail", id: planned.reply_to_message_id }],
        proposed_payload: {
          to: [planned.to],
          subject: planned.subject,
          body: text,
          reply_to_message_id: planned.reply_to_message_id,
          thread_id: planned.thread_id,
        },
        undo_plan: "Mail cannot be recalled; send a correction in the same thread.",
      });
      if (!filed.ok) {
        sendJson(res, filed.status, { error: filed.error });
        return;
      }
      const ran = await approveAndExecute(
        ctx.service,
        filed.payload,
        approver,
        "approved by the admin who confirmed the reply",
      );
      if (planned.member_id) {
        cacheFor(ctx).delete(planned.member_id);
      }
      sendJson(res, ran.ok ? 200 : 502, {
        action: ctx.service.getProposal(filed.payload.id) ?? filed.payload,
        execution: ran.ok ? { status: "executed" } : { status: "not_executed", reason: ran.reason },
      });
    }),
  ),
];

async function planReply(
  ctx: AdminBotRouteContext,
  body: Record<string, unknown>,
): Promise<PlannedReply> {
  const reviewId = typeof body.email_review_id === "string" ? body.email_review_id.trim() : "";
  if (reviewId) {
    const item = ctx.store.getEmailReview(reviewId);
    if (!item) {
      throw new Error("That held email is no longer in the review queue.");
    }
    const to = bareAddress(item.sender);
    if (!to.includes("@")) {
      throw new Error("The held email has no sender address to reply to.");
    }
    return {
      to,
      subject: replySubject(item.subject),
      reply_to_message_id: item.message_id,
      thread_id: item.thread_id,
      email_review_id: item.message_id,
    };
  }
  const memberId = typeof body.member_id === "string" ? body.member_id.trim() : "";
  const threadId = typeof body.thread_id === "string" ? body.thread_id.trim() : "";
  const member = memberId ? ctx.store.getLabMember(memberId) : undefined;
  if (!member) {
    throw new Error("Member not found.");
  }
  if (!threadId) {
    throw new Error("Choose the thread to reply to.");
  }
  const threads = await memberThreads(ctx, member);
  const thread = threads.find((entry) => entry.id === threadId);
  const last = thread?.messages.at(-1);
  if (!thread || !last) {
    throw new Error("That thread is not one of this member's recent threads.");
  }
  const to = replyCounterparty(thread);
  if (!to || !memberAddresses(member).includes(to)) {
    throw new Error(
      "The other side of this thread is not one of the member's addresses, so the reply is not sent from here.",
    );
  }
  return {
    to,
    subject: replySubject(thread.subject),
    reply_to_message_id: last.id,
    thread_id: thread.id,
    member_id: member.id,
  };
}
