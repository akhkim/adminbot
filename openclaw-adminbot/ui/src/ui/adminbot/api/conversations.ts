// AdminBot client: reply to email and Slack in place.
//
// Mirrors the service's api/routes/mail-threads.ts and slack-conversations.ts. The client never
// names an address or a Slack id: it names a member, a thread or a held Email Review item, and the
// service chooses the recipient. `previewEmailReply` returns that choice so the confirmation can
// name it before anything is sent.
import { authedJson, type AuthResult, mapErrorResponse } from "../auth/session.ts";

export type MailMessage = {
  id: string;
  from: string;
  to: string[];
  subject: string;
  date: string;
  body: string;
  from_us: boolean;
};

export type MailThread = {
  id: string;
  subject: string;
  last_at: string;
  messages: MailMessage[];
  reply_to: string | null;
};

export type SlackMessage = {
  ts: string;
  at: string;
  text: string;
  from_us: boolean;
  thread_ts?: string;
};

export type EmailReplyPreview = {
  to: string;
  subject: string;
  thread_id: string;
};

export type ReplyTarget = { member_id: string; thread_id: string } | { email_review_id: string };

export type SendOutcome = { executed: boolean; reason?: string };

async function call<T>(
  baseUrl: string,
  path: string,
  method: "GET" | "POST",
  token: string,
  payload?: unknown,
): Promise<AuthResult<T>> {
  const result = await authedJson(baseUrl, path, method, token, payload);
  if ("unreachable" in result) {
    return { ok: false, kind: "unreachable" };
  }
  if (!result.response.ok && result.response.status !== 502) {
    return { ok: false, ...mapErrorResponse(result.response, result.body, { weakOn400: false }) };
  }
  if (!result.response.ok) {
    const message = (result.body as { error?: { message?: string } } | null)?.error?.message;
    return { ok: false, kind: "unreachable", ...(message ? { message } : {}) };
  }
  return { ok: true, value: result.body as T };
}

export async function fetchMemberMailThreads(
  memberId: string,
  token: string,
  baseUrl: string,
): Promise<AuthResult<MailThread[]>> {
  const result = await call<{ threads: MailThread[] }>(
    baseUrl,
    `/email/threads?member=${encodeURIComponent(memberId)}`,
    "GET",
    token,
  );
  return result.ok ? { ok: true, value: result.value.threads } : result;
}

export async function previewEmailReply(
  target: ReplyTarget,
  token: string,
  baseUrl: string,
): Promise<AuthResult<EmailReplyPreview>> {
  const result = await call<{ preview: EmailReplyPreview }>(
    baseUrl,
    "/email/threads/reply",
    "POST",
    token,
    { ...target, body: "", preview: true },
  );
  return result.ok ? { ok: true, value: result.value.preview } : result;
}

function outcome(body: { execution?: { status?: string; reason?: string } }): SendOutcome {
  return body.execution?.status === "executed"
    ? { executed: true }
    : { executed: false, reason: body.execution?.reason ?? "Not sent." };
}

export async function sendEmailReply(
  target: ReplyTarget,
  text: string,
  token: string,
  baseUrl: string,
): Promise<AuthResult<SendOutcome>> {
  const result = await call<{ execution?: { status?: string; reason?: string } }>(
    baseUrl,
    "/email/threads/reply",
    "POST",
    token,
    { ...target, body: text },
  );
  return result.ok ? { ok: true, value: outcome(result.value) } : result;
}

export async function fetchMemberSlackConversation(
  memberId: string,
  token: string,
  baseUrl: string,
): Promise<AuthResult<{ slack_user_id: string | null; messages: SlackMessage[] }>> {
  return await call(
    baseUrl,
    `/slack/conversations?member=${encodeURIComponent(memberId)}`,
    "GET",
    token,
  );
}

export async function sendSlackReply(
  memberId: string,
  text: string,
  threadTs: string | undefined,
  token: string,
  baseUrl: string,
): Promise<AuthResult<SendOutcome>> {
  const result = await call<{ execution?: { status?: string; reason?: string } }>(
    baseUrl,
    "/slack/conversations/reply",
    "POST",
    token,
    { member_id: memberId, text, ...(threadTs ? { thread_ts: threadTs } : {}) },
  );
  return result.ok ? { ok: true, value: outcome(result.value) } : result;
}
