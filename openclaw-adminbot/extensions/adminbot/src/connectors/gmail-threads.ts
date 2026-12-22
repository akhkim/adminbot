// Reads the mail AdminBot exchanged with one person, grouped into threads, for the reply-in-place
// views. Read-only by construction: gog runs with `--readonly`, the exact `gmail.messages.search`
// command path and `--wrap-untrusted`, so nothing here can send, label or delete.
//
// The bodies are untrusted text from outside the lab. They are shown to the admin and never handed
// to a model or interpolated into a command.
import { createGogCaptureWith } from "./gog.js";

export type MailMessage = {
  id: string;
  thread_id: string;
  from: string;
  to: string[];
  cc: string[];
  subject: string;
  /** ISO time, or "" when the provider gave none. */
  date: string;
  body: string;
  /** Sent by AdminBot's own mailbox. */
  from_us: boolean;
};

export type MailThread = {
  id: string;
  subject: string;
  last_at: string;
  messages: MailMessage[];
};

/** The threads that involve any of these addresses, newest first. */
export type MailThreadReader = (addresses: readonly string[]) => Promise<MailThread[]>;

type Capture = (args: string[]) => Promise<string>;

const MAX_MESSAGES = 60;
const BODY_LIMIT = 8_000;
const LOOKBACK = "365d";
const EMAIL = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/u;

export function createGogMailThreadReader(
  options: { capture?: Capture; env?: NodeJS.ProcessEnv } = {},
): MailThreadReader {
  const env = options.env ?? process.env;
  const capture = options.capture ?? createGogCaptureWith({ env });
  const account = env.GOG_ACCOUNT?.trim() || env.ADMINBOT_BOT_EMAIL?.trim() || "";
  const own = new Set(
    [env.GOG_ACCOUNT, env.ADMINBOT_BOT_EMAIL, env.ADMINBOT_LAB_EMAIL]
      .map((value) => value?.trim().toLowerCase())
      .filter((value): value is string => Boolean(value)),
  );
  return async (addresses) => {
    const query = mailSearchQuery(addresses);
    if (!query) {
      return [];
    }
    const args = [
      "--json",
      "--no-input",
      "--readonly",
      "--wrap-untrusted",
      "--enable-commands-exact",
      "gmail.messages.search",
      ...(account ? ["--account", account] : []),
      "gmail",
      "messages",
      "search",
      query,
      "--max",
      String(MAX_MESSAGES),
      "--full",
      // gog leaves to/cc out of its JSON without this, and replyCounterparty needs them to know
      // whom AdminBot last wrote to.
      "--include-recipients",
      "--results-only",
    ];
    let stdout: string;
    try {
      stdout = await capture(args);
    } catch (error) {
      // Older gog releases omit recipient headers. Retry only a flag parser error,
      // retaining the read-only command restriction and every other safeguard.
      if (
        !(error instanceof Error) ||
        !/^(?:gog command failed \(exit 2\): )?unknown flag --include-recipients(?:\s|$)/u.test(
          error.message,
        )
      ) {
        throw error;
      }
      stdout = await capture(args.filter((arg) => arg !== "--include-recipients"));
    }
    return groupThreads(parseMessages(stdout, own));
  };
}

/**
 * `{from:a to:a cc:a from:b …} newer_than:365d`. Only well-formed addresses are used, so a stored
 * value cannot widen the search with Gmail operators of its own.
 */
export function mailSearchQuery(addresses: readonly string[]): string | undefined {
  const clean = [
    ...new Set(
      addresses.map((address) => address.trim().toLowerCase()).filter((a) => EMAIL.test(a)),
    ),
  ];
  if (clean.length === 0) {
    return undefined;
  }
  const terms = clean.flatMap((address) => [`from:${address}`, `to:${address}`, `cc:${address}`]);
  return `{${terms.join(" ")}} newer_than:${LOOKBACK}`;
}

export function parseMessages(stdout: string, own: ReadonlySet<string>): MailMessage[] {
  let payload: unknown;
  try {
    payload = JSON.parse(stdout);
  } catch {
    throw new Error("gog returned mail that is not JSON");
  }
  const rows = Array.isArray(payload)
    ? payload
    : (((payload as { messages?: unknown[] })?.messages ??
        (payload as { results?: unknown[] })?.results ??
        []) as unknown[]);
  const out: MailMessage[] = [];
  for (const value of rows) {
    if (!value || typeof value !== "object") {
      continue;
    }
    const row = value as Record<string, unknown>;
    const id = text(row.id ?? row.messageId);
    if (!id) {
      continue;
    }
    const from = firstAddress(text(row.from ?? header(row, "From")));
    out.push({
      id,
      thread_id: text(row.threadId ?? row.thread_id) || id,
      from,
      to: addressList(text(row.to ?? header(row, "To"))),
      cc: addressList(text(row.cc ?? header(row, "Cc"))),
      // Fenced like the body: the subject is quoted back as "Re: ..." on a reply, so a fence left on
      // it reaches the member's inbox.
      subject: unwrap(text(row.subject ?? header(row, "Subject"))),
      date: isoDate(row),
      body: unwrap(text(row.body ?? row.text ?? row.snippet)).slice(0, BODY_LIMIT),
      from_us: own.has(from),
    });
  }
  return out;
}

export function groupThreads(messages: readonly MailMessage[]): MailThread[] {
  const byThread = new Map<string, MailMessage[]>();
  for (const message of messages) {
    const list = byThread.get(message.thread_id) ?? [];
    list.push(message);
    byThread.set(message.thread_id, list);
  }
  return [...byThread.entries()]
    .map(([id, list]) => {
      const sorted = list.toSorted((a, b) => a.date.localeCompare(b.date));
      return {
        id,
        subject: sorted[0]?.subject ?? "",
        last_at: sorted.at(-1)?.date ?? "",
        messages: sorted,
      };
    })
    .toSorted((a, b) => b.last_at.localeCompare(a.last_at));
}

/**
 * Who a reply to this thread goes to: the other side of its last message. When AdminBot wrote
 * last, that is who it wrote to; otherwise it is who wrote. When AdminBot's last message carries
 * no recipient (a gog that predates --include-recipients), it falls back to the latest outside
 * writer. A Reply-To header is not consulted: the sender sets it, and it is how a reply gets
 * steered somewhere the admin did not mean.
 */
export function replyCounterparty(thread: MailThread): string | undefined {
  const last = thread.messages.at(-1);
  if (!last) {
    return undefined;
  }
  if (!last.from_us) {
    return last.from || undefined;
  }
  return last.to[0] ?? thread.messages.findLast((m) => !m.from_us && m.from)?.from;
}

function header(row: Record<string, unknown>, name: string): unknown {
  const headers = (
    row.payload as { headers?: Array<{ name?: string; value?: string }> } | undefined
  )?.headers;
  return headers?.find((entry) => entry.name?.toLowerCase() === name.toLowerCase())?.value;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
}

function addressList(value: string): string[] {
  return value
    .split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/u)
    .map(firstAddress)
    .filter(Boolean);
}

function firstAddress(value: string): string {
  const angled = /<([^>]+)>/u.exec(value)?.[1];
  const candidate = (angled ?? value).trim().toLowerCase();
  return EMAIL.test(candidate) ? candidate : "";
}

function isoDate(row: Record<string, unknown>): string {
  const internal = Number(row.internalDate);
  if (Number.isFinite(internal) && internal > 0) {
    return new Date(internal).toISOString();
  }
  const raw = text(row.date ?? header(row, "Date"));
  const parsed = raw ? Date.parse(raw) : Number.NaN;
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : "";
}

// `--wrap-untrusted` fences external text for agents (security/external-content.ts):
//
//   <<<EXTERNAL_UNTRUSTED_CONTENT id="X">>>
//   Source: google_api          <- metadata lines, then a "---" line
//   ---
//   the text itself
//   <<<END_EXTERNAL_UNTRUSTED_CONTENT id="X">>>
//
// The UI and a reply's "Re:" subject want the text itself. The cut is at the end marker carrying
// the same id, so a fake end marker written inside an email cannot shorten it; anything inside
// stays as it was written.
const FENCE_START = /<<<EXTERNAL_UNTRUSTED_CONTENT id="([^"]+)">>>/u;
const METADATA_LINE = /^[A-Z][A-Za-z ]*: /u;

export function unwrap(value: string): string {
  const start = FENCE_START.exec(value);
  if (!start) {
    // Older and hand-written fences: drop whole marker lines.
    return value
      .split("\n")
      .filter((line) => !/^\s*<{2,}\s*\/?\s*(?:untrusted|external)[^>]*>{2,}\s*$/iu.test(line))
      .join("\n")
      .trim();
  }
  const from = start.index + start[0].length;
  const stop = value.lastIndexOf(`<<<END_EXTERNAL_UNTRUSTED_CONTENT id="${start[1]}">>>`);
  let inner = value.slice(from, stop > from ? stop : undefined).replace(/^\r?\n/u, "");
  const lines = inner.split("\n");
  const separator = lines.findIndex((line) => line.trim() === "---");
  if (separator > 0 && lines.slice(0, separator).every((line) => METADATA_LINE.test(line))) {
    inner = lines.slice(separator + 1).join("\n");
  }
  return inner.trim();
}
