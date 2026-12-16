// Reads AdminBot's direct-message conversation with one member, for the reply-in-place view.
//
// Read-only Web API calls with the bot token: `conversations.open` (which returns the existing IM
// rather than creating a new one when it already exists) and `conversations.history`. Nothing is
// posted here; a reply goes through a `slack.send_message` proposal like every other message.
// The text is the member's own words: it is shown to the admin and never handed to a model.

export type SlackConversationMessage = {
  ts: string;
  /** ISO time, from the Slack timestamp. */
  at: string;
  user: string;
  text: string;
  /** Posted by AdminBot's bot user. */
  from_us: boolean;
  thread_ts?: string;
  reply_count?: number;
};

export type SlackConversation = {
  channel: string;
  messages: SlackConversationMessage[];
};

/** The DM with this Slack user, oldest message first. */
export type SlackConversationReader = (slackUserId: string) => Promise<SlackConversation>;

type SlackFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

const HISTORY_LIMIT = 40;
const SLACK_USER = /^[UW][A-Z0-9]{2,}$/u;

function slackCaller(options: { token: () => string; fetchImpl?: SlackFetch }) {
  const fetchImpl = options.fetchImpl ?? (globalThis.fetch as unknown as SlackFetch);
  return async (method: string, body: Record<string, unknown>) => {
    const response = await fetchImpl(`https://slack.com/api/${method}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${options.token()}`,
        "Content-Type": "application/json; charset=utf-8",
      },
      body: JSON.stringify(body),
    });
    const payload = (await response.json()) as Record<string, unknown>;
    if (!response.ok || payload.ok !== true) {
      // The method and Slack's error code only: never the token, never the request.
      throw new Error(`Slack ${method} failed: ${String(payload.error ?? response.status)}`);
    }
    return payload;
  };
}

async function openDm(call: ReturnType<typeof slackCaller>, slackUserId: string): Promise<string> {
  const opened = await call("conversations.open", { users: slackUserId, return_im: true });
  const channel = (opened.channel as { id?: unknown } | undefined)?.id;
  if (typeof channel !== "string" || !channel) {
    throw new Error("Slack returned no conversation for this member.");
  }
  return channel;
}

export function createSlackConversationReader(options: {
  token: () => string;
  fetchImpl?: SlackFetch;
}): SlackConversationReader {
  const call = slackCaller(options);
  let botUserId: string | undefined;
  return async (slackUserId) => {
    if (!SLACK_USER.test(slackUserId)) {
      throw new Error("The member has no valid Slack user id.");
    }
    if (!botUserId) {
      const auth = await call("auth.test", {});
      botUserId = typeof auth.user_id === "string" ? auth.user_id : "";
    }
    const channel = await openDm(call, slackUserId);
    const history = await call("conversations.history", { channel, limit: HISTORY_LIMIT });
    const rows = Array.isArray(history.messages) ? history.messages : [];
    return { channel, messages: normalizeSlackMessages(rows, botUserId ?? "") };
  };
}

export function normalizeSlackMessages(
  rows: readonly unknown[],
  botUserId: string,
): SlackConversationMessage[] {
  const out: SlackConversationMessage[] = [];
  for (const value of rows) {
    if (!value || typeof value !== "object") {
      continue;
    }
    const row = value as Record<string, unknown>;
    const ts = typeof row.ts === "string" ? row.ts : "";
    const seconds = Number.parseFloat(ts);
    if (!ts || !Number.isFinite(seconds)) {
      continue;
    }
    const user = typeof row.user === "string" ? row.user : "";
    const fromUs = Boolean(row.bot_id) || (botUserId !== "" && user === botUserId);
    out.push({
      ts,
      at: new Date(seconds * 1000).toISOString(),
      user,
      text: typeof row.text === "string" ? row.text : "",
      from_us: fromUs,
      ...(typeof row.thread_ts === "string" && row.thread_ts !== ts
        ? { thread_ts: row.thread_ts }
        : {}),
      ...(typeof row.reply_count === "number" ? { reply_count: row.reply_count } : {}),
    });
  }
  // Slack answers newest first; a conversation reads oldest first.
  return out.toSorted((a, b) => Number.parseFloat(a.ts) - Number.parseFloat(b.ts));
}

/** One emoji on a message: Slack's name for it and who added it. */
export type SlackMessageReaction = { name: string; users: string[] };

/**
 * The reactions on one message AdminBot sent to this member, or undefined when that message is
 * not in their DM any more (deleted). Read from the member's own DM, opened from their user id,
 * never from a channel id stored with the send: a reaction counts only where only they could add it.
 */
export type SlackReactionReader = (
  slackUserId: string,
  ts: string,
) => Promise<SlackMessageReaction[] | undefined>;

const SLACK_TS = /^\d+\.\d+$/u;

/**
 * `conversations.history` bounded to the one message returns its reactions inline (`reactions:
 * [{name, users, count}]`), so the bot's `im:history` scope is enough: no `reactions:read`.
 */
export function createSlackReactionReader(options: {
  token: () => string;
  fetchImpl?: SlackFetch;
}): SlackReactionReader {
  const call = slackCaller(options);
  return async (slackUserId, ts) => {
    if (!SLACK_USER.test(slackUserId)) {
      throw new Error("The member has no valid Slack user id.");
    }
    if (!SLACK_TS.test(ts)) {
      throw new Error("Not a Slack message timestamp.");
    }
    const channel = await openDm(call, slackUserId);
    const history = await call("conversations.history", {
      channel,
      latest: ts,
      oldest: ts,
      inclusive: true,
      limit: 1,
    });
    const rows = Array.isArray(history.messages) ? history.messages : [];
    const row = rows.find(
      (value): value is Record<string, unknown> =>
        Boolean(value) && typeof value === "object" && (value as { ts?: unknown }).ts === ts,
    );
    if (!row) {
      return undefined;
    }
    return normalizeSlackReactions(row.reactions);
  };
}

export function normalizeSlackReactions(value: unknown): SlackMessageReaction[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const out: SlackMessageReaction[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") {
      continue;
    }
    const { name, users } = item as { name?: unknown; users?: unknown };
    if (typeof name !== "string" || !name) {
      continue;
    }
    out.push({
      name,
      users: Array.isArray(users)
        ? users.filter((user): user is string => typeof user === "string")
        : [],
    });
  }
  return out;
}
