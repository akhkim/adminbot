import { afterEach, describe, expect, it, vi } from "vitest";
import type { MailThread } from "../connectors/gmail-threads.js";
import type { SlackConversation } from "../connectors/slack-conversations.js";
import type { AdminBotLabMemberInput, AdminBotStoredProposal } from "../contracts/actions.js";
import { withCompleteProfile } from "../contracts/profile-completion.test-helpers.js";
import { createAdminBotMockService } from "./server.js";

const SERVICE_TOKEN = "test-service-token";
const running: Array<ReturnType<typeof createAdminBotMockService>> = [];

afterEach(async () => {
  while (running.length > 0) {
    const mock = running.pop();
    if (!mock) {
      continue;
    }
    await new Promise<void>((resolve, reject) => {
      mock.server.close((error) => (error ? reject(error) : resolve()));
    });
    mock.close();
  }
});

const THREADS: MailThread[] = [
  {
    id: "thread-ada",
    subject: "Onboarding guide",
    last_at: "2026-11-02T10:00:00.000Z",
    messages: [
      {
        id: "msg-1",
        thread_id: "thread-ada",
        from: "bot@lab.example",
        to: ["ada@example.com"],
        cc: [],
        subject: "Onboarding guide",
        date: "2026-11-01T10:00:00.000Z",
        body: "Welcome",
        from_us: true,
      },
      {
        id: "msg-2",
        thread_id: "thread-ada",
        from: "ada@example.com",
        to: ["bot@lab.example"],
        cc: [],
        subject: "Re: Onboarding guide",
        date: "2026-11-02T10:00:00.000Z",
        body: "Thanks, one question",
        from_us: false,
      },
    ],
  },
  {
    // The other side is a stranger who wrote into a thread that mentions Ada.
    id: "thread-stranger",
    subject: "Forwarded",
    last_at: "2026-11-01T09:00:00.000Z",
    messages: [
      {
        id: "msg-9",
        thread_id: "thread-stranger",
        from: "stranger@elsewhere.example",
        to: ["bot@lab.example"],
        cc: ["ada@example.com"],
        subject: "Forwarded",
        date: "2026-11-01T09:00:00.000Z",
        body: "Hello",
        from_us: false,
      },
    ],
  },
];

const CONVERSATION: SlackConversation = {
  channel: "D0123",
  messages: [
    {
      ts: "1730000000.000100",
      at: "2024-10-27T03:33:20.000Z",
      user: "UADA",
      text: "Is the meeting moved?",
      from_us: false,
    },
  ],
};

async function startService() {
  const executed: AdminBotStoredProposal[] = [];
  const readMailThreads = vi.fn(async () => THREADS);
  const readSlackConversation = vi.fn(async () => CONVERSATION);
  const mock = createAdminBotMockService({
    serviceToken: SERVICE_TOKEN,
    readMailThreads,
    readSlackConversation,
    executor: {
      execute: async (proposal) => {
        executed.push(proposal);
        return { handled: true };
      },
    },
  });
  await new Promise<void>((resolve, reject) => {
    mock.server.once("error", reject);
    mock.server.listen(0, "127.0.0.1", () => {
      mock.server.off("error", reject);
      resolve();
    });
  });
  const address = mock.server.address();
  if (!address || typeof address === "string") {
    throw new Error("missing mock service address");
  }
  running.push(mock);
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const seed = (input: AdminBotLabMemberInput) => {
    const result = mock.service.upsertLabMember(withCompleteProfile(input));
    if (!result.ok) {
      throw new Error(result.error.message);
    }
  };
  seed({
    id: "admin",
    name: "Admin Example",
    email: "admin@example.com",
    privilege_level: "admin",
  });
  seed({
    id: "ada",
    name: "Ada Example",
    email: "ada@example.com",
    privilege_level: "member",
    slack_user_id: "UADA",
  });
  seed({
    id: "bob",
    name: "Bob Example",
    email: "bob@example.com",
    privilege_level: "member",
  });
  const adminToken = await memberToken(mock, baseUrl, "admin", "admin@example.com");
  const bobToken = await memberToken(mock, baseUrl, "bob", "bob@example.com");
  const call = (path: string, init: { body?: unknown; token?: string } = {}) =>
    fetch(`${baseUrl}${path}`, {
      method: init.body === undefined ? "GET" : "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${init.token ?? adminToken}`,
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
  return { mock, call, executed, readMailThreads, readSlackConversation, bobToken };
}

async function memberToken(
  mock: ReturnType<typeof createAdminBotMockService>,
  baseUrl: string,
  memberId: string,
  email: string,
): Promise<string> {
  await fetch(`${baseUrl}/auth/claim`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ member_id: memberId, email, password: "correcthorse" }),
  });
  const pending = await fetch(`${baseUrl}/auth/registrations?status=pending`, {
    headers: { Authorization: `Bearer ${SERVICE_TOKEN}` },
  });
  const registration = (
    (await pending.json()) as { registrations: Array<{ id: string; member_id?: string }> }
  ).registrations.find((entry) => entry.member_id === memberId);
  if (!registration) {
    throw new Error(`no pending registration for ${memberId}`);
  }
  const approved = await mock.auth.approveRegistration(registration.id, "seed-admin");
  if (!approved.ok) {
    throw new Error(approved.error.message);
  }
  const res = await fetch(`${baseUrl}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: "correcthorse" }),
  });
  return ((await res.json()) as { session_token: string }).session_token;
}

describe("email reply in place", () => {
  it("lists a member's threads with the server-chosen counterparty", async () => {
    const { call, readMailThreads } = await startService();
    const res = await call("/email/threads?member=ada");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { threads: Array<{ id: string; reply_to: string }> };
    expect(body.threads.map((thread) => [thread.id, thread.reply_to])).toEqual([
      ["thread-ada", "ada@example.com"],
      ["thread-stranger", "stranger@elsewhere.example"],
    ]);
    expect(readMailThreads).toHaveBeenCalledWith(expect.arrayContaining(["ada@example.com"]));
    // The second open is served from the cache.
    await call("/email/threads?member=ada");
    expect(readMailThreads).toHaveBeenCalledTimes(1);
  });

  it("refuses the thread list to a non-admin", async () => {
    const { call, bobToken } = await startService();
    expect((await call("/email/threads?member=ada", { token: bobToken })).status).toBe(403);
  });

  it("previews the recipient without sending anything", async () => {
    const { call, executed } = await startService();
    const res = await call("/email/threads/reply", {
      body: { member_id: "ada", thread_id: "thread-ada", body: "Hi", preview: true },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      preview: {
        to: "ada@example.com",
        subject: "Re: Onboarding guide",
        reply_to_message_id: "msg-2",
      },
    });
    expect(executed).toEqual([]);
  });

  it("sends a confirmed reply through an approved email.reply action", async () => {
    const { call, executed, mock } = await startService();
    const res = await call("/email/threads/reply", {
      body: { member_id: "ada", thread_id: "thread-ada", body: "Here is the answer." },
    });
    expect(res.status).toBe(200);
    expect(executed).toHaveLength(1);
    const [proposal] = executed;
    expect(proposal?.type).toBe("email.reply");
    expect(proposal?.proposed_payload).toMatchObject({
      to: ["ada@example.com"],
      subject: "Re: Onboarding guide",
      body: "Here is the answer.",
      reply_to_message_id: "msg-2",
    });
    const stored = mock.service.getProposal(proposal?.id ?? "");
    expect(stored?.status).toBe("executed");
  });

  it("refuses a thread whose other side is not one of the member's addresses", async () => {
    const { call, executed } = await startService();
    const res = await call("/email/threads/reply", {
      body: { member_id: "ada", thread_id: "thread-stranger", body: "Hello" },
    });
    expect(res.status).toBe(400);
    expect(executed).toEqual([]);
  });

  it("replies to a held Email Review item's sender", async () => {
    const { call, executed, mock } = await startService();
    mock.store.saveEmailReview({
      message_id: "held-1",
      thread_id: "held-thread",
      sender: "Venue Chair <chair@venue.example>",
      subject: "Camera ready",
      category: "venue",
      updated_at: "2026-11-01T00:00:00.000Z",
    });
    const preview = await call("/email/threads/reply", {
      body: { email_review_id: "held-1", body: "", preview: true },
    });
    expect(await preview.json()).toMatchObject({ preview: { to: "chair@venue.example" } });
    const sent = await call("/email/threads/reply", {
      body: { email_review_id: "held-1", body: "Thanks, noted." },
    });
    expect(sent.status).toBe(200);
    expect(executed[0]?.proposed_payload).toMatchObject({
      to: ["chair@venue.example"],
      reply_to_message_id: "held-1",
      thread_id: "held-thread",
    });
  });

  it("refuses a send from a non-admin", async () => {
    const { call, executed, bobToken } = await startService();
    const res = await call("/email/threads/reply", {
      token: bobToken,
      body: { member_id: "ada", thread_id: "thread-ada", body: "Hi" },
    });
    expect(res.status).toBe(403);
    expect(executed).toEqual([]);
  });
});

describe("Slack reply in place", () => {
  it("reads the DM with the member's own Slack id", async () => {
    const { call, readSlackConversation } = await startService();
    const res = await call("/slack/conversations?member=ada");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      slack_user_id: "UADA",
      messages: [{ text: "Is the meeting moved?" }],
    });
    expect(readSlackConversation).toHaveBeenCalledWith("UADA");
  });

  it("answers an empty list for a member without Slack", async () => {
    const { call, readSlackConversation } = await startService();
    const res = await call("/slack/conversations?member=bob");
    expect(await res.json()).toMatchObject({ slack_user_id: null, messages: [] });
    expect(readSlackConversation).not.toHaveBeenCalled();
  });

  it("sends a confirmed reply as an approved slack.send_message to the member", async () => {
    const { call, executed } = await startService();
    const res = await call("/slack/conversations/reply", {
      body: { member_id: "ada", text: "Yes, to Thursday.", thread_ts: "1730000000.000100" },
    });
    expect(res.status).toBe(200);
    expect(executed[0]?.type).toBe("slack.send_message");
    expect(executed[0]?.proposed_payload).toMatchObject({
      target: "user:UADA",
      message: "Yes, to Thursday.",
      threadTs: "1730000000.000100",
    });
  });

  it("refuses a thread that is not in the member's DM", async () => {
    const { call, executed } = await startService();
    const res = await call("/slack/conversations/reply", {
      body: { member_id: "ada", text: "Hi", thread_ts: "1111.2222" },
    });
    expect(res.status).toBe(400);
    expect(executed).toEqual([]);
  });

  it("refuses a send from a non-admin", async () => {
    const { call, executed, bobToken } = await startService();
    const res = await call("/slack/conversations/reply", {
      token: bobToken,
      body: { member_id: "ada", text: "Hi" },
    });
    expect(res.status).toBe(403);
    expect(executed).toEqual([]);
  });
});
