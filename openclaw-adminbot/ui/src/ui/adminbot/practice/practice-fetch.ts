// Practice mode around window.fetch. Kept free of the window and the store so it can be tested with
// a fake fetch and plain callbacks (practice-install.ts wires it to the page).
//
// Two jobs, both about what the member sees; the server decides what is sent:
//  - practice OFF (on an account that practises): a request that reaches people first asks "This
//    will really be sent" with the recipients and their count. Cancel answers a synthetic 400 and
//    nothing leaves the browser.
//  - practice ON: the server answers 409 `practice_not_sent` with the would-be request; this hands
//    that to the "Not sent (practice)" panel, unless the server marks it `background` (a write the
//    page made by itself). The response itself still reaches the caller, so the page shows its own
//    error line as well.

export const PRACTICE_NOT_SENT_CODE = "practice_not_sent";
export const PRACTICE_CANCELLED_CODE = "practice_cancelled";
export const PRACTICE_CANCELLED_MESSAGE = "Cancelled. Nothing was sent.";

export type RealSendPreview = {
  method: string;
  path: string;
  recipients: string[];
  recipient_count: number;
  subject?: string;
};

export type PracticeNotSent = {
  message: string;
  /** A write the page made by itself (location, notifications read): refused, but not shown. */
  background?: boolean;
  checklist_item?: string;
  would_send?: {
    method?: string;
    path?: string;
    recipients?: string[];
    recipient_count?: number;
    subject?: string;
    body?: string;
    payload?: unknown;
  };
};

export type PracticeFetchOptions = {
  fetch: typeof fetch;
  /** AdminBot's base URL, or null when nobody is signed in. Other origins are never touched. */
  baseUrl: () => string | null;
  /** Practice is on for the signed-in account. */
  isPracticeOn: () => boolean;
  /** Ask before a real send. Only called when `shouldConfirm()` says so. */
  shouldConfirm: () => boolean;
  confirmRealSend: (preview: RealSendPreview) => Promise<boolean>;
  onNotSent: (notSent: PracticeNotSent) => void;
  /** Called on every request to AdminBot, so the caller can notice a session change. */
  onRequest?: () => void;
};

// Requests that never reach anybody even though their path reads like it.
const NEVER_PEOPLE = [/^\/auth\//u, /^\/ui\/errors$/u, /^\/me\/practice$/u, /^\/calendar\/event-draft$/u];
const PEOPLE_PATH = /(^|\/|-)(send|invite|invites|nudge|nudges|reply|notify|remind|announce)(\/|-|$)/u;

/** A write that would put something in front of other people: an email, a Slack DM, an invite. */
export function reachesPeople(method: string, pathname: string): boolean {
  const upper = method.toUpperCase();
  if (upper === "GET" || upper === "HEAD" || upper === "OPTIONS") {
    return false;
  }
  if (NEVER_PEOPLE.some((pattern) => pattern.test(pathname))) {
    return false;
  }
  if (upper === "POST" && pathname === "/calendar/events") {
    return true;
  }
  return PEOPLE_PATH.test(pathname);
}

// Mirrors RECIPIENT_KEYS in extensions/adminbot/src/kernel/practice-mode.ts.
const RECIPIENT_KEYS = new Set([
  "to",
  "cc",
  "bcc",
  "recipients",
  "recipient",
  "recipient_member_ids",
  "member_ids",
  "members",
  "attendees",
  "add",
  "guests",
  "invitees",
  "emails",
  "email",
  "slack_user_id",
  "slack_user_ids",
  "user_ids",
  "user_id",
]);

function token(value: unknown): string | undefined {
  if (typeof value === "string") {
    return value.trim() || undefined;
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    for (const key of ["email", "member_id", "id", "slack_user_id"]) {
      if (typeof record[key] === "string" && record[key]) {
        return record[key] as string;
      }
    }
  }
  return undefined;
}

/** Every distinct recipient named in a request body, two levels deep. */
export function recipientsOf(body: unknown, depth = 0): string[] {
  if (!body || typeof body !== "object" || Array.isArray(body) || depth > 2) {
    return [];
  }
  const found = new Set<string>();
  for (const [key, value] of Object.entries(body as Record<string, unknown>)) {
    if (RECIPIENT_KEYS.has(key.toLowerCase())) {
      for (const item of Array.isArray(value) ? value : [value]) {
        const name = token(item);
        if (name) {
          found.add(name);
        }
      }
    } else if (value && typeof value === "object" && !Array.isArray(value)) {
      for (const name of recipientsOf(value, depth + 1)) {
        found.add(name);
      }
    }
  }
  return [...found];
}

function parseBody(body: BodyInit | null | undefined): unknown {
  if (typeof body !== "string") {
    return undefined;
  }
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

function cancelledResponse(): Response {
  return new Response(
    JSON.stringify({ error: { code: PRACTICE_CANCELLED_CODE, message: PRACTICE_CANCELLED_MESSAGE } }),
    { status: 400, headers: { "Content-Type": "application/json" } },
  );
}

export function createPracticeFetch(options: PracticeFetchOptions): typeof fetch {
  const wrapped = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const base = options.baseUrl();
    const href =
      typeof input === "string" ? input : input instanceof URL ? input.href : (input as Request).url;
    if (!base || !href.startsWith(base)) {
      return options.fetch(input, init);
    }
    options.onRequest?.();
    const method = (
      init?.method ?? (typeof input === "object" && "method" in input ? input.method : "GET")
    ).toUpperCase();
    if (method === "GET" || method === "HEAD") {
      return options.fetch(input, init);
    }
    let pathname: string;
    try {
      pathname = new URL(href).pathname.slice(new URL(base).pathname.replace(/\/$/u, "").length);
    } catch {
      return options.fetch(input, init);
    }
    if (!options.isPracticeOn() && reachesPeople(method, pathname) && options.shouldConfirm()) {
      const body = parseBody(init?.body) as Record<string, unknown> | undefined;
      const recipients = recipientsOf(body);
      const subject =
        typeof body?.subject === "string"
          ? body.subject
          : typeof body?.title === "string"
            ? body.title
            : typeof body?.summary === "string"
              ? body.summary
              : undefined;
      const go = await options.confirmRealSend({
        method,
        path: pathname,
        recipients,
        recipient_count: recipients.length,
        ...(subject ? { subject } : {}),
      });
      if (!go) {
        return cancelledResponse();
      }
    }
    const response = await options.fetch(input, init);
    if (response.status === 409) {
      try {
        const json = (await response.clone().json()) as {
          error?: { code?: string; message?: string };
          practice?: Omit<PracticeNotSent, "message">;
        };
        if (json?.error?.code === PRACTICE_NOT_SENT_CODE && json.practice?.background !== true) {
          options.onNotSent({
            message: json.error.message ?? "Not sent (practice).",
            ...json.practice,
          });
        }
      } catch {
        // Not JSON: an ordinary conflict, not practice.
      }
    }
    return response;
  };
  return wrapped as typeof fetch;
}
