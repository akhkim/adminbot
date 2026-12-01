// Practice mode, browser side: what GET /me/practice said about the signed-in account, and the
// admin's view of everybody's switch. Module state with subscribers, so the banner, the profile
// switch and the button labels all follow one copy without threading it through app-render.
//
// The server is the gate (extensions/adminbot/src/api/routes/practice.ts); nothing here decides
// whether a request is sent. This only shows the member what the server will do.
import { loadSettings } from "../../storage.ts";
import { memberAuthHeaders } from "../api/device-clock.ts";
import { loadStoredMemberSession, resolveAdminBotBaseUrl } from "../auth/session.ts";

export type PracticeChecklistItem = { id: string; label: string; done: boolean };

export type PracticeWouldSend = {
  method?: string;
  path?: string;
  recipients?: string[];
  recipient_count?: number;
  subject?: string;
  body?: string;
  payload?: unknown;
};

export type PracticeLogEntry = {
  id: string;
  type: string;
  timestamp: string;
  details: {
    reason?: string;
    method?: string;
    path?: string;
    checklist_item?: string;
    would_send?: PracticeWouldSend;
  } & Record<string, unknown>;
};

export type PracticeState = {
  loaded: boolean;
  enabled: boolean;
  allow_self_toggle: boolean;
  can_toggle: boolean;
  /** The account has had practice switched on at some point (the server keeps a record). */
  has_record: boolean;
  checklist: PracticeChecklistItem[];
  log: PracticeLogEntry[];
};

export type PracticeAccount = {
  member_id: string;
  name?: string;
  enabled: boolean;
  allow_self_toggle?: boolean;
};

const EMPTY: PracticeState = {
  loaded: false,
  enabled: false,
  allow_self_toggle: true,
  can_toggle: false,
  has_record: false,
  checklist: [],
  log: [],
};

let state: PracticeState = EMPTY;
let accounts: Map<string, PracticeAccount> | null = null;
let loadedForToken: string | null = null;
let pageFetch: typeof fetch = (...args) => fetch(...args);
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // One broken subscriber must not stop the others.
    }
  }
}

/** Uses the page's own fetch, unwrapped, so the store's calls are never intercepted. */
export function setPracticeFetch(fetchImpl: typeof fetch): void {
  pageFetch = fetchImpl;
}

export function subscribePractice(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function practiceState(): PracticeState {
  return state;
}

export function isPracticeOn(): boolean {
  return state.enabled;
}

function session(): { baseUrl: string; token: string } | null {
  try {
    const stored = loadStoredMemberSession();
    return stored
      ? { baseUrl: resolveAdminBotBaseUrl(loadSettings()), token: stored.sessionToken }
      : null;
  } catch {
    return null;
  }
}

export function practiceBaseUrl(): string | null {
  return session()?.baseUrl ?? null;
}

async function call(
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; json: unknown } | null> {
  const current = session();
  if (!current) {
    return null;
  }
  try {
    const response = await pageFetch(`${current.baseUrl}${path}`, {
      method,
      headers: {
        ...memberAuthHeaders(current.token),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, json: await response.json().catch(() => null) };
  } catch {
    return null;
  }
}

function applyOwn(json: unknown): void {
  const value = (json ?? {}) as Partial<PracticeState> & { updated_at?: string };
  state = {
    loaded: true,
    enabled: value.enabled === true,
    allow_self_toggle: value.allow_self_toggle !== false,
    can_toggle: value.can_toggle === true,
    has_record: Boolean(value.updated_at) || value.enabled === true,
    checklist: Array.isArray(value.checklist) ? value.checklist : state.checklist,
    log: Array.isArray(value.log) ? value.log : state.log,
  };
}

/** Reloads the signed-in account's practice state. Quiet on failure: the server still gates. */
export async function refreshPractice(): Promise<PracticeState> {
  const current = session();
  if (!current) {
    loadedForToken = null;
    if (state !== EMPTY) {
      state = EMPTY;
      emit();
    }
    return state;
  }
  loadedForToken = current.token;
  const result = await call("GET", "/me/practice");
  if (result && result.status === 200) {
    applyOwn(result.json);
    emit();
  }
  return state;
}

/** Refreshes when the signed-in session changed since the last load (sign-in, "view as", sign-out). */
export function refreshPracticeIfSessionChanged(): void {
  const token = session()?.token ?? null;
  if (token !== loadedForToken) {
    void refreshPractice();
  }
}

export async function setOwnPractice(enabled: boolean): Promise<{ ok: boolean; message?: string }> {
  const result = await call("PUT", "/me/practice", { enabled });
  if (!result) {
    return { ok: false, message: "Could not reach AdminBot. Nothing changed." };
  }
  if (result.status !== 200) {
    const message = (result.json as { error?: { message?: string } } | null)?.error?.message;
    return { ok: false, message: message ?? `Could not switch practice mode (${result.status}).` };
  }
  await refreshPractice();
  return { ok: true };
}

// --- Admin: everybody's switch -------------------------------------------------------------------

let accountsLoading: Promise<void> | null = null;

export function practiceAccount(memberId: string): PracticeAccount | undefined {
  return accounts?.get(memberId);
}

export function practiceAccountsLoaded(): boolean {
  return accounts !== null;
}

/** Loads GET /lab/practice-accounts once; every member switch on the page shares the one call. */
export function loadPracticeAccounts(force = false): Promise<void> {
  if (accountsLoading && !force) {
    return accountsLoading;
  }
  accountsLoading = (async () => {
    const result = await call("GET", "/lab/practice-accounts");
    const list =
      result && result.status === 200
        ? ((result.json as { accounts?: PracticeAccount[] } | null)?.accounts ?? [])
        : [];
    accounts = new Map(list.map((account) => [account.member_id, account]));
    emit();
  })();
  return accountsLoading;
}

export async function setMemberPractice(
  memberId: string,
  patch: { enabled?: boolean; allow_self_toggle?: boolean },
): Promise<{ ok: boolean; message?: string }> {
  const result = await call("PUT", `/lab/members/${encodeURIComponent(memberId)}/practice`, patch);
  if (!result || result.status !== 200) {
    const message = (result?.json as { error?: { message?: string } } | null)?.error?.message;
    return { ok: false, message: message ?? "Could not switch practice mode for this member." };
  }
  const saved = result.json as PracticeAccount;
  accounts ??= new Map();
  accounts.set(memberId, { ...saved, member_id: memberId });
  emit();
  // An admin switching their own account changes the banner too.
  void refreshPractice();
  return { ok: true };
}

// --- Names for the "This will really be sent" confirmation ----------------------------------------

let memberNames: Promise<Map<string, string>> | null = null;

/**
 * Turns member ids into "Name <email>", the way the server names them in the "Not sent" panel.
 * One roster call per page, kept only when it succeeds; anything unknown stays as it was.
 */
export async function describeRecipients(tokens: string[]): Promise<string[]> {
  if (tokens.length === 0) {
    return tokens;
  }
  memberNames ??= (async () => {
    const result = await call("GET", "/lab/members?view=summary");
    if (!result || result.status !== 200) {
      memberNames = null;
      return new Map<string, string>();
    }
    type Row = { id?: string; name?: string; email?: string };
    const rows = (result.json as { members?: Row[] } | null)?.members ?? [];
    return new Map(
      rows
        .filter((row): row is Row & { id: string } => typeof row.id === "string")
        .map((row) => [
          row.id,
          row.name && row.email ? `${row.name} <${row.email}>` : (row.name ?? row.email ?? row.id),
        ]),
    );
  })();
  const names = await memberNames;
  return tokens.map((token) => names.get(token) ?? token);
}

/** Test hook: forget everything. */
export function resetPracticeStoreForTests(next?: Partial<PracticeState>): void {
  state = next ? { ...EMPTY, loaded: true, ...next } : EMPTY;
  memberNames = null;
  accounts = null;
  accountsLoading = null;
  loadedForToken = null;
  emit();
}
