// Reads every public channel's members and recent history for the inactivity sweep. Read only:
// removals go through the slack.remove_from_channel executor like every other Slack effect.
//
// Failure is reported, never papered over. The workspace user list and the channel list are the
// frame of the whole run, so either failing aborts it. A single channel's members, history or
// thread replies failing marks that channel incomplete and the policy skips it: a quiet channel
// and an unread one look the same from here, and only the first is grounds for a removal.
import type { PublicChannelInactivityReader } from "../kernel/service.public-channel-inactivity.js";
import type {
  PublicChannelAccount,
  PublicChannelRead,
} from "../workflows/members/public-channel-inactivity.js";
import { adminBotSlackBotToken, type SlackAdminFetch } from "./slack-admin.js";

/** SlackAdminFetch, plus the response headers a rate-limit retry reads when they are there. */
export type SlackReadFetch = (
  ...args: Parameters<SlackAdminFetch>
) => Promise<
  Awaited<ReturnType<SlackAdminFetch>> & { headers?: { get(name: string): string | null } }
>;

/**
 * How far before the window thread parents are looked for. A reply inside the window can sit under
 * a parent from well before it, and Slack only lists threads by their parent's timestamp; four
 * windows (~20 weeks at the default) catches every thread a lab realistically revives.
 */
const THREAD_LOOKBACK_WINDOWS = 4;
const MAX_RATE_LIMIT_RETRIES = 3;
const MAX_RETRY_AFTER_SECONDS = 60;

type SlackBody = Record<string, unknown> & {
  ok?: boolean;
  error?: string;
  response_metadata?: { next_cursor?: string };
};

type SlackMessage = {
  ts?: string;
  user?: string;
  subtype?: string;
  reply_count?: number;
  latest_reply?: string;
};

function slackTsToIso(ts: string | undefined): string | undefined {
  const seconds = Number(ts);
  return Number.isFinite(seconds) && seconds > 0
    ? new Date(seconds * 1000).toISOString()
    : undefined;
}

function toSlackTs(date: Date): string {
  return (date.getTime() / 1000).toFixed(6);
}

function newer(current: string | undefined, candidate: string): string {
  return current && current >= candidate ? current : candidate;
}

export function createPublicChannelInactivityReader(
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: SlackReadFetch = (input, init) =>
    globalThis.fetch(input, { ...init, signal: AbortSignal.timeout(30_000) }),
  sleep: (ms: number) => Promise<void> = (ms) =>
    new Promise((resolve) => {
      setTimeout(resolve, ms);
    }),
): PublicChannelInactivityReader {
  return async ({ oldest, now }) => {
    const token = adminBotSlackBotToken(env);

    async function call(method: string, params: Record<string, string>): Promise<SlackBody> {
      for (let attempt = 0; ; attempt += 1) {
        const response = await fetchImpl(
          `https://slack.com/api/${method}?${new URLSearchParams(params)}`,
          { method: "GET", headers: { Authorization: `Bearer ${token}` } },
        );
        // Reading every channel's history is the heaviest Slack pass AdminBot makes; a rate limit
        // partway through is expected, and waiting it out beats skipping half the channels.
        if (response.status === 429 && attempt < MAX_RATE_LIMIT_RETRIES) {
          const retryAfter = Number(response.headers?.get("retry-after") ?? "1");
          await sleep(
            Math.min(
              Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 1,
              MAX_RETRY_AFTER_SECONDS,
            ) * 1000,
          );
          continue;
        }
        const body = JSON.parse(await response.text()) as SlackBody;
        if (!response.ok || body.ok !== true) {
          throw new Error(`Slack ${method} failed: ${body.error ?? response.status}`);
        }
        return body;
      }
    }

    async function pages(method: string, field: string, extra: Record<string, string>) {
      const items: unknown[] = [];
      const seen = new Set<string>();
      let cursor = "";
      do {
        const body = await call(method, { limit: "200", ...extra, ...(cursor ? { cursor } : {}) });
        const page = body[field];
        if (!Array.isArray(page)) {
          throw new Error(`Slack ${method} returned no ${field}`);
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

    const homeTeam = (await call("auth.test", {})).team_id;
    const accounts: Record<string, PublicChannelAccount> = {};
    for (const value of await pages("users.list", "members", {})) {
      const user = value as {
        id?: string;
        team_id?: string;
        is_bot?: boolean;
        is_app_user?: boolean;
        is_stranger?: boolean;
        deleted?: boolean;
        profile?: { first_name?: string };
      };
      if (!user.id) {
        throw new Error("Slack returned a user without an ID");
      }
      accounts[user.id] = {
        id: user.id,
        is_bot: user.is_bot === true || user.is_app_user === true || user.id === "USLACKBOT",
        deleted: user.deleted === true,
        external:
          user.is_stranger === true ||
          (typeof homeTeam === "string" && Boolean(user.team_id) && user.team_id !== homeTeam),
        ...(user.profile?.first_name?.trim() ? { first_name: user.profile.first_name.trim() } : {}),
      };
    }

    const listed = (await pages("conversations.list", "channels", {
      types: "public_channel",
      exclude_archived: "true",
    })) as Array<{
      id?: string;
      name?: string;
      is_general?: boolean;
      is_member?: boolean;
      is_archived?: boolean;
      is_private?: boolean;
      is_ext_shared?: boolean;
    }>;

    const windowTs = toSlackTs(oldest);
    const lookbackTs = toSlackTs(
      new Date(
        oldest.getTime() - (THREAD_LOOKBACK_WINDOWS - 1) * (now.getTime() - oldest.getTime()),
      ),
    );
    const channels: PublicChannelRead[] = [];
    for (const entry of listed) {
      if (!entry.id || !entry.name || entry.is_archived === true || entry.is_private === true) {
        continue;
      }
      const read: PublicChannelRead = {
        id: entry.id,
        name: entry.name,
        is_general: entry.is_general === true,
        members: [],
        history_complete: false,
        last_posted_at: {},
        joined_at: {},
      };
      channels.push(read);
      // The bot reads history only where it is a member; elsewhere "no message seen" means
      // "not allowed to look", so the channel stays incomplete and is skipped.
      if (entry.is_member !== true) {
        read.history_error = "AdminBot is not a member of this channel";
        continue;
      }
      try {
        const members = await pages("conversations.members", "members", { channel: entry.id });
        if (members.some((id) => typeof id !== "string")) {
          throw new Error("Slack returned a channel member without an ID");
        }
        read.members = members as string[];
        const record = (message: SlackMessage) => {
          const at = slackTsToIso(message.ts);
          if (!at || !message.user || !message.ts || Number(message.ts) < Number(windowTs)) {
            return;
          }
          if (message.subtype === "channel_join") {
            read.joined_at[message.user] = newer(read.joined_at[message.user], at);
          } else if (message.subtype !== "channel_leave") {
            read.last_posted_at[message.user] = newer(read.last_posted_at[message.user], at);
          }
        };
        const history = (await pages("conversations.history", "messages", {
          channel: entry.id,
          oldest: lookbackTs,
          inclusive: "true",
        })) as SlackMessage[];
        for (const message of history) {
          record(message);
          if (
            message.ts &&
            (message.reply_count ?? 0) > 0 &&
            Number(message.latest_reply ?? "0") >= Number(windowTs)
          ) {
            const replies = (await pages("conversations.replies", "messages", {
              channel: entry.id,
              ts: message.ts,
              oldest: windowTs,
              inclusive: "true",
            })) as SlackMessage[];
            replies.forEach(record);
          }
        }
        read.history_complete = true;
      } catch (error) {
        read.history_complete = false;
        read.history_error = error instanceof Error ? error.message : String(error);
      }
    }

    // Members that users.list does not hold belong to another organization (Slack Connect). One
    // lookup each; a lookup that fails leaves the account unknown, which the policy reports for a
    // person rather than removing.
    const strangers = new Set(
      channels.flatMap((channel) => channel.members).filter((id) => !accounts[id]),
    );
    for (const id of strangers) {
      try {
        const body = await call("users.info", { user: id });
        const user = body.user as
          | { id?: string; is_bot?: boolean; is_app_user?: boolean; deleted?: boolean }
          | undefined;
        if (user?.id === id) {
          accounts[id] = {
            id,
            is_bot: user.is_bot === true || user.is_app_user === true,
            deleted: user.deleted === true,
            external: true,
          };
        }
      } catch {
        // Left unknown on purpose; see above.
      }
    }

    return {
      window_start: oldest.toISOString(),
      channels,
      accounts,
    };
  };
}
