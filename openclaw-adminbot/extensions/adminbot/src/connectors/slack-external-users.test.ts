import { describe, expect, it, vi } from "vitest";
import { createExternalSlackUserReader } from "./slack-external-users.js";
import type { SlackUsersFetch } from "./slack-users.js";

// Synthetic workspace only. Every call goes to this mock; nothing here reaches slack.com.
const ENV = { SLACK_BOT_TOKEN: "xoxb-test-token" } as NodeJS.ProcessEnv;

type Reply = { status?: number; body: Record<string, unknown> };

function reader(handle: (method: string, params: URLSearchParams) => Reply) {
  const calls: string[] = [];
  const fetchImpl = vi.fn<SlackUsersFetch>(async (input) => {
    const url = new URL(input);
    const method = url.pathname.replace("/api/", "");
    calls.push(
      `${method}:${url.searchParams.get("channel") ?? url.searchParams.get("user") ?? ""}`,
    );
    const { status = 200, body } = handle(method, url.searchParams);
    return {
      ok: status < 300,
      status,
      headers: { get: () => "2" },
      text: async () => JSON.stringify(body),
    };
  });
  const sleep = vi.fn(async () => {});
  return { read: createExternalSlackUserReader(ENV, { fetchImpl, sleep }), calls, sleep };
}

const CHANNELS = [
  { id: "CSHARED", name: "shared", is_ext_shared: true },
  { id: "CHOME", name: "home" },
  { id: "CBROKEN", name: "broken", is_ext_shared: true },
];

function workspace(method: string, params: URLSearchParams): Reply {
  if (method === "users.list") {
    return { body: { ok: true, members: [{ id: "UHOME" }] } };
  }
  if (method === "conversations.list") {
    return { body: { ok: true, channels: CHANNELS } };
  }
  if (method === "conversations.members") {
    return params.get("channel") === "CSHARED"
      ? { body: { ok: true, members: ["UHOME", "UEXT"] } }
      : { body: { ok: false, error: "not_in_channel" } };
  }
  const id = params.get("user") ?? "";
  return id === "UGONE"
    ? { body: { ok: false, error: "user_not_found" } }
    : {
        body: { ok: true, user: { id, profile: { image_512: `https://avatars.test/${id}.png` } } },
      };
}

describe("external Slack user reader", () => {
  it("looks up shared-channel and linked outsiders, and reports what it could not read", async () => {
    const { read, calls } = reader(workspace);
    const result = await read(["UHOME", "ULINKED", "UGONE"]);
    expect(result.users.map((user) => [user.id, user.image]).toSorted()).toEqual([
      ["UEXT", "https://avatars.test/UEXT.png"],
      ["ULINKED", "https://avatars.test/ULINKED.png"],
    ]);
    expect(result.failed_channels).toEqual([
      { channel: "broken", reason: "Slack conversations.members failed: not_in_channel" },
    ]);
    expect(result.failed_users).toEqual([
      { slack_user_id: "UGONE", reason: "Slack users.info failed: user_not_found" },
    ]);
    // Neither the workspace's own account nor an unshared channel costs a call.
    expect(calls).not.toContain("users.info:UHOME");
    expect(calls).not.toContain("conversations.members:CHOME");
  });

  it("reads public channels when the token lacks the private-channel scope", async () => {
    const { read } = reader((method, params) =>
      method === "conversations.list" && params.get("types")?.includes("private_channel")
        ? { body: { ok: false, error: "missing_scope" } }
        : workspace(method, params),
    );
    const result = await read([]);
    expect(result.users.map((user) => user.id)).toEqual(["UEXT"]);
    expect(result.failed_channels[0]?.channel).toBe("(private channels)");
  });

  it("waits out a rate limit and retries the same account", async () => {
    let limited = false;
    const { read, sleep } = reader((method, params) => {
      if (method === "users.info" && !limited) {
        limited = true;
        return { status: 429, body: { ok: false } };
      }
      return workspace(method, params);
    });
    expect((await read([])).users).toHaveLength(1);
    expect(sleep).toHaveBeenCalledWith(2000);
  });

  it.each(["users.list", "conversations.list"])("aborts when %s fails", async (broken) => {
    const { read } = reader((method, params) =>
      method === broken
        ? { body: { ok: false, error: "invalid_auth" } }
        : workspace(method, params),
    );
    await expect(read([])).rejects.toThrow("invalid_auth");
  });

  it("aborts on an empty workspace, where everybody would look external", async () => {
    const { read } = reader((method, params) =>
      method === "users.list" ? { body: { ok: true, members: [] } } : workspace(method, params),
    );
    await expect(read([])).rejects.toThrow("returned no accounts");
  });
});
