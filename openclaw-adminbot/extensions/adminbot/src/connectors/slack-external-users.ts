/**
 * Reads the Slack Connect accounts AdminBot can see, for the quarterly external photo sync.
 *
 * Read-only: `conversations.list` and `conversations.members` find who is in the shared channels,
 * and `users.info` describes each one, because `users.list` omits other organizations' accounts.
 *
 * The workspace list and the channel list are the frame of the run, so either failing throws. One
 * channel or one account failing is reported instead: a photo left alone costs nothing.
 */
import type {
  ExternalSlackRead,
  ExternalSlackUserReader,
} from "../workflows/members/external-slack-photos.js";
import { adminBotSlackBotToken } from "./slack-admin.js";
import {
  createSlackUserDirectoryReader,
  normalizeSlackUser,
  slackRetryAfterMs,
  type SlackUsersReaderOptions,
} from "./slack-users.js";

type SlackBody = Record<string, unknown> & {
  ok?: boolean;
  error?: string;
  response_metadata?: { next_cursor?: string };
};

class SlackReadError extends Error {
  constructor(
    method: string,
    readonly code: string,
  ) {
    super(`Slack ${method} failed: ${code}`);
  }
}

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function createExternalSlackUserReader(
  env: NodeJS.ProcessEnv = process.env,
  options: SlackUsersReaderOptions = {},
): ExternalSlackUserReader {
  const fetchImpl =
    options.fetchImpl ??
    ((input: string, init: { method: string; headers: Record<string, string> }) =>
      globalThis.fetch(input, { ...init, signal: AbortSignal.timeout(30_000) }));
  const sleep =
    options.sleep ??
    ((ms) =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, ms);
      }));
  const maxRetries = options.maxRetries ?? 5;
  const readWorkspace = createSlackUserDirectoryReader(env, options);

  return async (linkedIds) => {
    const token = adminBotSlackBotToken(env);

    async function call(method: string, params: Record<string, string>): Promise<SlackBody> {
      for (let attempt = 0; ; attempt += 1) {
        const response = await fetchImpl(
          `https://slack.com/api/${method}?${new URLSearchParams(params)}`,
          { method: "GET", headers: { Authorization: `Bearer ${token}` } },
        );
        const raw = await response.text();
        let body: SlackBody = {};
        try {
          body = raw ? (JSON.parse(raw) as SlackBody) : {};
        } catch {
          // Not JSON: reported below by its HTTP status.
        }
        if (response.status === 429 || body.error === "ratelimited") {
          if (attempt >= maxRetries) {
            throw new SlackReadError(method, "ratelimited");
          }
          await sleep(slackRetryAfterMs(response.headers?.get("retry-after")));
          continue;
        }
        if (!response.ok || body.ok !== true) {
          throw new SlackReadError(method, body.error ?? String(response.status));
        }
        return body;
      }
    }

    async function pages(
      method: string,
      field: string,
      extra: Record<string, string>,
    ): Promise<unknown[]> {
      const items: unknown[] = [];
      const seen = new Set<string>();
      let cursor = "";
      do {
        const body = await call(method, { limit: "200", ...extra, ...(cursor ? { cursor } : {}) });
        const page = body[field];
        if (!Array.isArray(page)) {
          throw new SlackReadError(method, `no ${field}`);
        }
        items.push(...page);
        cursor = body.response_metadata?.next_cursor?.trim() ?? "";
        if (cursor && seen.has(cursor)) {
          throw new Error("Slack repeated a pagination cursor");
        }
        seen.add(cursor);
      } while (cursor);
      return items;
    }

    const listChannels = (types: string) =>
      pages("conversations.list", "channels", { types, exclude_archived: "true" });

    const workspace = new Set((await readWorkspace()).map((user) => user.id));
    if (workspace.size === 0) {
      // Everybody would look external.
      throw new Error("Slack users.list returned no accounts");
    }
    const result: ExternalSlackRead = { users: [], failed_channels: [], failed_users: [] };

    let listed: unknown[];
    try {
      listed = await listChannels("public_channel,private_channel");
    } catch (error) {
      // Private channels need groups:read. Without it the public ones are still worth reading.
      if (!(error instanceof SlackReadError) || error.code !== "missing_scope") {
        throw error;
      }
      listed = await listChannels("public_channel");
      result.failed_channels.push({ channel: "(private channels)", reason: error.message });
    }

    const external = new Set(linkedIds.filter((id) => !workspace.has(id)));
    for (const entry of listed as { id?: string; name?: string; is_ext_shared?: boolean }[]) {
      if (!entry.id || entry.is_ext_shared !== true) {
        continue;
      }
      try {
        for (const id of await pages("conversations.members", "members", { channel: entry.id })) {
          if (typeof id === "string" && !workspace.has(id)) {
            external.add(id);
          }
        }
      } catch (error) {
        result.failed_channels.push({ channel: entry.name ?? entry.id, reason: reasonOf(error) });
      }
    }

    for (const id of external) {
      try {
        const { user } = await call("users.info", { user: id });
        if ((user as { id?: string } | undefined)?.id !== id) {
          throw new SlackReadError("users.info", "a different user came back");
        }
        result.users.push(normalizeSlackUser(user as Parameters<typeof normalizeSlackUser>[0]));
      } catch (error) {
        result.failed_users.push({ slack_user_id: id, reason: reasonOf(error) });
      }
    }
    return result;
  };
}
