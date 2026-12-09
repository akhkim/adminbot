import { afterEach, expect, it, vi } from "vitest";
import { clearStoredMemberSession, saveStoredMemberSession } from "../auth/session.ts";
import { CliPilotNotice } from "./cli-pilot.ts";

afterEach(() => {
  document.body.replaceChildren();
  clearStoredMemberSession();
  vi.unstubAllGlobals();
});

it("reports success only after AdminBot saves the CLI rating, and retains a failed comment for retry", async () => {
  saveStoredMemberSession({ sessionToken: "fixture-session", expiresAt: "2099-01-01T00:00:00Z" });
  const fetch = vi
    .fn()
    // The first read is the token list that decides whether to show the notice.
    .mockResolvedValueOnce(Response.json({ allowed: true, tokens: [] }))
    .mockResolvedValueOnce(Response.json({}, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ entry: { rating: 4 } }));
  vi.stubGlobal("fetch", fetch);
  const notice = document.createElement("adminbot-cli-pilot") as CliPilotNotice;
  notice.baseUrl = "http://127.0.0.1:8765";
  document.body.append(notice);
  await vi.waitFor(() => expect(notice.shadowRoot!.querySelector("form")).not.toBeNull());
  const root = notice.shadowRoot!;
  expect(root.querySelector("a")?.href).toContain("adminbot-cli-pilot-v2");
  expect(root.querySelector("textarea")!.maxLength).toBe(280);
  root.querySelector("select")!.value = "4";
  root.querySelector("textarea")!.value = "A sample report";
  root.querySelector("form")!.requestSubmit();
  await vi.waitFor(() =>
    expect(root.querySelector('[role="status"]')?.textContent).toContain("Try again"),
  );
  expect(root.querySelector("textarea")!.value).toBe("A sample report");
  root.querySelector("form")!.requestSubmit();
  await vi.waitFor(() =>
    expect(root.querySelector('[role="status"]')?.textContent).toContain("was saved"),
  );
  expect(JSON.parse(fetch.mock.calls[2][1].body)).toEqual({
    feature_id: "adminbot-cli",
    rating: 4,
    comment: "A sample report",
  });
});

it("shows no notice to a member who already holds a token, or may not hold one", async () => {
  saveStoredMemberSession({ sessionToken: "fixture-session", expiresAt: "2099-01-01T00:00:00Z" });
  for (const listing of [
    { allowed: true, tokens: [{ id: "t1" }] },
    { allowed: false, tokens: [] },
  ]) {
    const fetch = vi.fn().mockResolvedValue(Response.json(listing));
    vi.stubGlobal("fetch", fetch);
    const notice = document.createElement("adminbot-cli-pilot") as CliPilotNotice;
    notice.baseUrl = "http://127.0.0.1:8765";
    document.body.append(notice);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    await notice.updateComplete;
    expect(notice.shadowRoot!.querySelector("section")).toBeNull();
    notice.remove();
  }
});
