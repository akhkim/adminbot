import { describe, expect, it } from "vitest";
import { createSlackConversationReader, normalizeSlackMessages } from "./slack-conversations.js";

function fakeSlack(responses: Record<string, unknown>) {
  const calls: Array<{ method: string; body: unknown; auth: string }> = [];
  const fetchImpl = async (
    url: string,
    init: { method: string; headers: Record<string, string>; body: string },
  ) => {
    const method = url.replace("https://slack.com/api/", "");
    calls.push({ method, body: JSON.parse(init.body), auth: init.headers.Authorization ?? "" });
    return { ok: true, status: 200, json: async () => responses[method] ?? { ok: false } };
  };
  return { calls, fetchImpl };
}

describe("slack conversations", () => {
  it("opens the DM and reads its history oldest first", async () => {
    const { calls, fetchImpl } = fakeSlack({
      "auth.test": { ok: true, user_id: "UBOT" },
      "conversations.open": { ok: true, channel: { id: "D1" } },
      "conversations.history": {
        ok: true,
        messages: [
          { ts: "200.0", user: "UBOT", text: "Answer" },
          { ts: "100.0", user: "UADA", text: "Question" },
        ],
      },
    });
    const read = createSlackConversationReader({ token: () => "xoxb-test", fetchImpl });
    const conversation = await read("UADA");
    expect(conversation.channel).toBe("D1");
    expect(conversation.messages.map((m) => [m.text, m.from_us])).toEqual([
      ["Question", false],
      ["Answer", true],
    ]);
    expect(calls.map((c) => c.method)).toEqual([
      "auth.test",
      "conversations.open",
      "conversations.history",
    ]);
    expect(calls[1]?.body).toEqual({ users: "UADA", return_im: true });
  });

  it("refuses a malformed Slack id without calling Slack", async () => {
    const { calls, fetchImpl } = fakeSlack({});
    const read = createSlackConversationReader({ token: () => "xoxb-test", fetchImpl });
    await expect(read("not-an-id")).rejects.toThrow(/no valid Slack user id/u);
    expect(calls).toEqual([]);
  });

  it("reports Slack's error code without the token", async () => {
    const { fetchImpl } = fakeSlack({ "auth.test": { ok: false, error: "invalid_auth" } });
    const read = createSlackConversationReader({ token: () => "xoxb-secret", fetchImpl });
    const error = await read("UADA").catch((caught: Error) => caught);
    expect(String(error)).toContain("invalid_auth");
    expect(String(error)).not.toContain("xoxb-secret");
  });

  it("keeps thread parents and drops rows without a timestamp", () => {
    const messages = normalizeSlackMessages(
      [{ ts: "5.0", thread_ts: "1.0", text: "in thread" }, { text: "no ts" }, null],
      "UBOT",
    );
    expect(messages).toEqual([
      expect.objectContaining({ ts: "5.0", thread_ts: "1.0", from_us: false }),
    ]);
  });
});
