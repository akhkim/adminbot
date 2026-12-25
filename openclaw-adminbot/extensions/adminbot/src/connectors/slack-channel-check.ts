// Answers "is there a channel called this, and is AdminBot in it?" for a maintainer. Read only.
//
// The bot cannot tell a channel that does not exist from a private one it was never added to:
// Slack leaves both out of its list. So a missing name is `not_visible`, never "does not exist".
import { SLACK_CONVERSATION_ID, type SlackAdminFetch } from "./slack-admin.js";
import type { SlackReadFetch } from "./slack-public-channels.js";

const MAX_RATE_LIMIT_RETRIES = 3;
/** Somebody is waiting on the answer, so a longer wait than this is reported instead. */
const MAX_RETRY_AFTER_SECONDS = 20;
const MAX_SIMILAR = 5;

export type SlackChannelCheck =
  | {
      channel: string;
      state: "open" | "archived";
      id: string;
      name: string;
      private: boolean;
      bot_in_channel: boolean;
    }
  | { channel: string; state: "not_visible"; similar: string[] };

type ListedChannel = {
  id?: string;
  name?: string;
  is_archived?: boolean;
  is_private?: boolean;
  is_member?: boolean;
};

type ListBody = {
  ok?: boolean;
  error?: string;
  channels?: ListedChannel[];
  response_metadata?: { next_cursor?: string };
};

function parseBody(text: string): ListBody | undefined {
  try {
    return JSON.parse(text) as ListBody;
  } catch {
    return undefined;
  }
}

async function listEveryChannel(
  token: string,
  fetchImpl: SlackReadFetch,
  sleep: (ms: number) => Promise<void>,
): Promise<ListedChannel[]> {
  const channels: ListedChannel[] = [];
  const seen = new Set<string>();
  let cursor = "";
  let retries = 0;
  for (;;) {
    const params = new URLSearchParams({
      types: "public_channel,private_channel",
      exclude_archived: "false",
      limit: "1000",
      ...(cursor ? { cursor } : {}),
    });
    const response = await fetchImpl(`https://slack.com/api/conversations.list?${params}`, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}` },
    });
    const body = parseBody(await response.text());
    if (response.status === 429 && retries < MAX_RATE_LIMIT_RETRIES) {
      const asked = Number(response.headers?.get("retry-after"));
      const seconds = Number.isFinite(asked) && asked > 0 ? asked : 1;
      if (seconds <= MAX_RETRY_AFTER_SECONDS) {
        retries += 1;
        await sleep(seconds * 1000);
        continue;
      }
      throw new Error(`Slack is rate limiting AdminBot; try again in ${seconds} seconds`);
    }
    if (!response.ok || !body?.ok) {
      const detail = body?.error?.trim() || response.statusText || "unreadable response";
      throw new Error(`Slack channel lookup failed ${response.status}: ${detail}`);
    }
    if (!Array.isArray(body.channels)) {
      throw new Error("Slack channel lookup returned no channel list");
    }
    channels.push(...body.channels);
    cursor = body.response_metadata?.next_cursor?.trim() ?? "";
    if (!cursor) {
      return channels;
    }
    if (seen.has(cursor)) {
      throw new Error("Slack channel lookup repeated a pagination cursor");
    }
    seen.add(cursor);
  }
}

/** The words that identify a channel: "help-", "proj-" and "meeting-" say only what kind it is. */
function topicWords(name: string): string[] {
  const words = name.split(/[-_]+/u).filter(Boolean);
  return words.length > 1 ? words.slice(1) : words;
}

function sameWord(left: string, right: string): boolean {
  const [short, long] = left.length <= right.length ? [left, right] : [right, left];
  return short === long || (short.length >= 4 && long.startsWith(short));
}

function similarNames(wanted: string, channels: ListedChannel[]): string[] {
  const words = topicWords(wanted);
  return channels
    .flatMap(({ name, is_archived }) => {
      if (!name || is_archived) {
        return [];
      }
      const theirs = topicWords(name);
      const score = words.filter((word) => theirs.some((other) => sameWord(word, other))).length;
      return score > 0 ? [{ name, score }] : [];
    })
    .toSorted((left, right) => right.score - left.score || left.name.localeCompare(right.name))
    .slice(0, MAX_SIMILAR)
    .map(({ name }) => name);
}

/** Looks up each name or channel id in one walk. Throws rather than answer from a partial list. */
export async function checkSlackChannels(
  token: string,
  names: readonly string[],
  fetchImpl: SlackReadFetch = (input, init) =>
    globalThis.fetch(input, {
      ...(init as Parameters<SlackAdminFetch>[1]),
      signal: AbortSignal.timeout(30_000),
    }),
  sleep: (ms: number) => Promise<void> = (ms) =>
    new Promise((resolve) => {
      setTimeout(resolve, ms);
    }),
): Promise<SlackChannelCheck[]> {
  const channels = await listEveryChannel(token, fetchImpl, sleep);
  return names.map((channel) => {
    const byId = SLACK_CONVERSATION_ID.test(channel);
    const wanted = channel.toLowerCase();
    const found = channels.find((entry) => (byId ? entry.id === channel : entry.name === wanted));
    if (!found?.id || !found.name) {
      return {
        channel,
        state: "not_visible",
        similar: byId ? [] : similarNames(wanted, channels),
      };
    }
    return {
      channel,
      state: found.is_archived ? "archived" : "open",
      id: found.id,
      name: found.name,
      private: found.is_private === true,
      bot_in_channel: found.is_member === true,
    };
  });
}
