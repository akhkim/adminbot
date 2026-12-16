// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStorageMock } from "../../../test-helpers/storage.ts";
import type { UiSettings } from "../../storage.ts";
import { type CheckinReturnHost, returnToCheckin } from "./checkin-return.ts";
import { clearStoredMemberSession, saveStoredMemberSession } from "./session.ts";

const BASE_URL = "http://127.0.0.1:8765";
const EXPIRES = "2999-01-01T00:00:00.000Z";
const replace = vi.fn();

beforeEach(() => {
  replace.mockReset();
  vi.stubGlobal("localStorage", createStorageMock());
  vi.stubGlobal("window", { location: { replace } });
  saveStoredMemberSession({ sessionToken: "own-session", expiresAt: EXPIRES });
});

afterEach(() => {
  clearStoredMemberSession();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function cameFromMeeting(): CheckinReturnHost {
  return {
    settings: { adminBotUrl: BASE_URL } as unknown as UiSettings,
    checkinReturn: { meeting: "abcdefghij", state: "the-state" },
  };
}

function answer(status: number, body: unknown) {
  return vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(new Response(JSON.stringify(body), { status }));
}

describe("returnToCheckin", () => {
  it("takes a signed-in member back to their meeting with the code", async () => {
    const fetched = answer(200, { path: "/m/abcdefghij?code=one-time" });
    const host = cameFromMeeting();

    expect(await returnToCheckin(host)).toBe(true);

    const [url, init] = fetched.mock.calls[0];
    expect(url).toBe(`${BASE_URL}/auth/checkin-code`);
    expect(init?.headers).toMatchObject({ Authorization: "Bearer own-session" });
    expect(JSON.parse(String(init?.body))).toEqual({ meeting: "abcdefghij", state: "the-state" });
    expect(replace).toHaveBeenCalledWith(`${BASE_URL}/m/abcdefghij?code=one-time`);
    expect(host.checkinReturn).toBeNull();
  });

  it("checks an admin in as themselves while they view as somebody else", async () => {
    saveStoredMemberSession({
      sessionToken: "viewed-session",
      expiresAt: EXPIRES,
      impersonator: { sessionToken: "admin-session", expiresAt: EXPIRES },
    });
    const fetched = answer(200, { path: "/m/abcdefghij?code=one-time" });

    await returnToCheckin(cameFromMeeting());

    expect(fetched.mock.calls[0][1]?.headers).toMatchObject({
      Authorization: "Bearer admin-session",
    });
  });

  it("does nothing for an ordinary visit or a signed-out one", async () => {
    const fetched = answer(200, {});
    expect(await returnToCheckin({ ...cameFromMeeting(), checkinReturn: null })).toBe(false);
    clearStoredMemberSession();
    expect(await returnToCheckin(cameFromMeeting())).toBe(false);
    expect(fetched).not.toHaveBeenCalled();
  });

  it("keeps the meeting for after the next sign-in when this one has expired", async () => {
    answer(401, {});
    const host = cameFromMeeting();
    expect(await returnToCheckin(host)).toBe(false);
    expect(host.checkinReturn).not.toBeNull();
    expect(replace).not.toHaveBeenCalled();
  });

  it("stays here when the service cannot be reached", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("offline"));
    expect(await returnToCheckin(cameFromMeeting())).toBe(false);
    expect(replace).not.toHaveBeenCalled();
  });

  it.each([
    [404, {}],
    [200, { path: "//elsewhere.example/m/abcdefghij?code=x" }],
  ])("lets the check-in page explain any other answer (%i)", async (status, body) => {
    answer(status, body);
    expect(await returnToCheckin(cameFromMeeting())).toBe(true);
    expect(replace).toHaveBeenCalledWith(`${BASE_URL}/m/abcdefghij?signin=failed`);
  });
});
