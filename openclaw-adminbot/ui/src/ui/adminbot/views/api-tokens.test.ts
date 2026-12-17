import { afterEach, expect, it, vi } from "vitest";
import { clearStoredMemberSession, saveStoredMemberSession } from "../auth/session.ts";
import { ApiTokensSection, CliLoginApproval } from "./api-tokens.ts";

const SECRET = `abt_${"S".repeat(43)}_0badc0de`;
const row = {
  id: `tok_${"1".repeat(20)}`,
  name: "Claude on laptop",
  hint: "c0de",
  created_at: "2026-10-01T00:00:00Z",
  expires_at: "2026-10-31T00:00:00Z",
  ip_count: 1,
};

afterEach(() => {
  document.body.replaceChildren();
  clearStoredMemberSession();
  localStorage.clear();
  sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function stubService(handler: (path: string, init?: RequestInit) => unknown) {
  const calls: Array<{ path: string; init?: RequestInit }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = new URL(url).pathname;
      calls.push({ path, init });
      const body = handler(path, init);
      return body instanceof Response ? body : new Response(JSON.stringify(body), { status: 200 });
    }),
  );
  return calls;
}

it("renders nothing for a member who may not hold tokens", async () => {
  saveStoredMemberSession({ sessionToken: "synthetic-session", expiresAt: "2099-01-01T00:00:00Z" });
  const calls = stubService(() => ({ allowed: false, tokens: [] }));
  const element = document.createElement("adminbot-api-tokens") as ApiTokensSection;
  document.body.append(element);
  await vi.waitFor(() => expect(calls).toHaveLength(1));
  await element.updateComplete;
  expect(element.shadowRoot!.querySelector("section")).toBeNull();
});

it("shows a new token once and keeps it out of storage", async () => {
  saveStoredMemberSession({ sessionToken: "synthetic-session", expiresAt: "2099-01-01T00:00:00Z" });
  let tokens: unknown[] = [];
  const calls = stubService((path, init) => {
    if (path === "/auth/api-tokens" && init?.method === "POST") {
      tokens = [row];
      return { token: SECRET, api_token: row };
    }
    return { allowed: true, tokens };
  });
  const element = document.createElement("adminbot-api-tokens") as ApiTokensSection;
  document.body.append(element);
  const root = element.shadowRoot!;
  await vi.waitFor(() => expect(root.textContent).toContain("No active tokens"));

  [...root.querySelectorAll("button")].find((b) => b.textContent?.includes("New token"))!.click();
  await element.updateComplete;
  (root.querySelector('[name="name"]') as HTMLInputElement).value = "Claude on laptop";
  expect(root.querySelector('[name="password"]')).toBeNull();
  root
    .querySelector("form")!
    .dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));

  await vi.waitFor(() =>
    expect(root.querySelector('[data-testid="api-token-issued"]')).not.toBeNull(),
  );
  const minted = calls.find((c) => c.init?.method === "POST")!;
  // The default lasts until revoked or unused for 90 days, so no expires_in_days is sent.
  expect(JSON.parse(minted.init!.body as string)).toEqual({ name: "Claude on laptop" });
  expect(minted.init!.cache).toBe("no-store");
  expect((root.querySelector('[aria-label="New API token"]') as HTMLInputElement).value).toBe(
    SECRET,
  );
  await vi.waitFor(() =>
    expect(root.querySelectorAll('[data-testid="api-token-row"]')).toHaveLength(1),
  );
  const stored = JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage });
  expect(stored).not.toContain(SECRET);

  [...root.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Done")!.click();
  await element.updateComplete;
  expect(root.textContent).not.toContain(SECRET);
  expect(root.querySelector('[aria-label="New API token"]')).toBeNull();
});

it("revokes a token only after confirmation", async () => {
  saveStoredMemberSession({ sessionToken: "synthetic-session", expiresAt: "2099-01-01T00:00:00Z" });
  const calls = stubService(() => ({ allowed: true, tokens: [row] }));
  const confirm = vi.fn(() => false);
  vi.stubGlobal("confirm", confirm);
  const element = document.createElement("adminbot-api-tokens") as ApiTokensSection;
  document.body.append(element);
  const root = element.shadowRoot!;
  await vi.waitFor(() =>
    expect(root.querySelectorAll('[data-testid="api-token-row"]')).toHaveLength(1),
  );
  const revoke = () =>
    [...root.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Revoke")!.click();

  revoke();
  expect(calls.some((c) => c.init?.method === "DELETE")).toBe(false);
  confirm.mockReturnValue(true);
  revoke();
  await vi.waitFor(() =>
    expect(calls.find((c) => c.init?.method === "DELETE")?.path).toBe(`/auth/api-tokens/${row.id}`),
  );
});

it("approves a CLI login only after the terminal's code is typed, and reports back", async () => {
  saveStoredMemberSession({ sessionToken: "synthetic-session", expiresAt: "2099-01-01T00:00:00Z" });
  const calls = stubService((path) =>
    path === "/auth/device/lookup"
      ? {
          user_code: "BCDF-GHJK",
          name: "adminbot CLI on laptop",
          expires_in_days: 30,
          token_role: "power_user",
          web_role: "admin",
          requested_ip: "203.0.113.7",
          expires_at: "2026-10-27T00:10:00Z",
        }
      : { approved: true },
  );
  const element = document.createElement("adminbot-cli-login") as CliLoginApproval;
  document.body.append(element);
  const root = element.shadowRoot!;
  await element.updateComplete;
  // Nothing is looked up until the member types the code: the link carries none.
  expect(calls).toHaveLength(0);
  expect(root.querySelector('[name="password"]')).toBeNull();
  const button = (label: string) =>
    [...root.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
  const input = root.querySelector<HTMLInputElement>('[data-testid="cli-login-code"]')!;
  const type = async (value: string) => {
    input.value = value;
    input.dispatchEvent(new Event("input"));
    await element.updateComplete;
  };
  expect(button("Continue")!.disabled).toBe(true);
  await type("BCDF-GH");
  expect(button("Continue")!.disabled).toBe(true);
  await type("bcdf ghjk");
  expect(button("Continue")!.disabled).toBe(false);
  expect(button("Approve")).toBeUndefined();
  root.querySelector("form")!.requestSubmit();
  await vi.waitFor(() => expect(root.textContent).toContain("adminbot CLI on laptop"));
  expect(JSON.parse(calls[0]!.init!.body as string)).toEqual({ user_code: "BCDF-GHJK" });
  expect(root.textContent).toContain("203.0.113.7");
  expect(root.textContent).toContain("CLI access with your admin permissions");
  expect(root.textContent!.replace(/\s+/gu, " ")).toContain(
    "If someone sent you a code or this link, deny it.",
  );

  const done = vi.fn();
  element.addEventListener("cli-login-done", done);
  button("Approve")!.click();
  await vi.waitFor(() =>
    expect(root.querySelector('[data-testid="cli-login-outcome"]')).not.toBeNull(),
  );
  expect(calls.at(-1)!.path).toBe("/auth/device/approve");
  expect(JSON.parse(calls.at(-1)!.init!.body as string)).toEqual({ user_code: "BCDF-GHJK" });
  button("Close")!.click();
  expect(done).toHaveBeenCalledOnce();
});

it("explains a wrong or expired code instead of offering approval", async () => {
  saveStoredMemberSession({ sessionToken: "synthetic-session", expiresAt: "2099-01-01T00:00:00Z" });
  stubService(
    () => new Response(JSON.stringify({ error: { message: "not found" } }), { status: 404 }),
  );
  const element = document.createElement("adminbot-cli-login") as CliLoginApproval;
  document.body.append(element);
  const root = element.shadowRoot!;
  await element.updateComplete;
  const input = root.querySelector<HTMLInputElement>('[data-testid="cli-login-code"]')!;
  input.value = "BCDFGHJK";
  input.dispatchEvent(new Event("input"));
  await element.updateComplete;
  root.querySelector("form")!.requestSubmit();
  await vi.waitFor(() =>
    expect(root.textContent).toContain("No sign-in is waiting with that code"),
  );
  expect(
    [...root.querySelectorAll("button")].some((b) => b.textContent?.trim() === "Approve"),
  ).toBe(false);
});

it("says why an account that cannot hold tokens is refused, not that the code is unknown", async () => {
  saveStoredMemberSession({ sessionToken: "synthetic-session", expiresAt: "2099-01-01T00:00:00Z" });
  stubService(
    () =>
      new Response(
        JSON.stringify({ error: { message: "API tokens are not available for your account" } }),
        { status: 403 },
      ),
  );
  const element = document.createElement("adminbot-cli-login") as CliLoginApproval;
  document.body.append(element);
  const root = element.shadowRoot!;
  await element.updateComplete;
  const input = root.querySelector<HTMLInputElement>('[data-testid="cli-login-code"]')!;
  input.value = "BCDFGHJK";
  input.dispatchEvent(new Event("input"));
  await element.updateComplete;
  root.querySelector("form")!.requestSubmit();
  await vi.waitFor(() =>
    expect(root.textContent).toContain("API tokens are not available for your account"),
  );
  expect(root.textContent).not.toContain("No sign-in is waiting");
});

it("offers a way to type a terminal code from a bare /profile", async () => {
  saveStoredMemberSession({ sessionToken: "synthetic-session", expiresAt: "2099-01-01T00:00:00Z" });
  const calls = stubService(() => ({ allowed: true, tokens: [] }));
  const element = document.createElement("adminbot-api-tokens") as ApiTokensSection;
  const opened = vi.fn();
  document.body.addEventListener("cli-login-open", opened);
  document.body.append(element);
  const find = () =>
    element.shadowRoot!.querySelector<HTMLButtonElement>('[data-testid="cli-login-enter-code"]');
  await vi.waitFor(() => expect(find()).not.toBeNull());
  const button = find();
  expect(button?.textContent?.trim()).toBe("Enter a terminal code");
  button!.click();
  expect(opened).toHaveBeenCalledTimes(1);
  // Opening the box calls nothing: only a typed code is ever sent to the service.
  expect(calls).toHaveLength(1);
});

it("creates a read-only token when the box is ticked and labels it in the list", async () => {
  saveStoredMemberSession({ sessionToken: "synthetic-session", expiresAt: "2099-01-01T00:00:00Z" });
  const readOnlyRow = { ...row, name: "Developer script", read_only: true as const };
  let tokens: unknown[] = [];
  const calls = stubService((path, init) => {
    if (path === "/auth/api-tokens" && init?.method === "POST") {
      tokens = [readOnlyRow];
      return { token: SECRET, api_token: readOnlyRow };
    }
    return { allowed: true, tokens };
  });
  const element = document.createElement("adminbot-api-tokens") as ApiTokensSection;
  document.body.append(element);
  const root = element.shadowRoot!;
  await vi.waitFor(() => expect(root.textContent).toContain("No active tokens"));

  [...root.querySelectorAll("button")].find((b) => b.textContent?.includes("New token"))!.click();
  await element.updateComplete;
  (root.querySelector('[name="name"]') as HTMLInputElement).value = "Developer script";
  (root.querySelector('[data-testid="api-token-read-only-input"]') as HTMLInputElement).checked =
    true;
  root
    .querySelector("form")!
    .dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));

  await vi.waitFor(() =>
    expect(root.querySelector('[data-testid="api-token-read-only"]')).not.toBeNull(),
  );
  const minted = calls.find((c) => c.init?.method === "POST")!;
  expect(JSON.parse(minted.init!.body as string)).toEqual({
    name: "Developer script",
    read_only: true,
  });
});
