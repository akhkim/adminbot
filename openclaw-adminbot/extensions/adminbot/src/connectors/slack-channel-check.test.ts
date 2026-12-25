import { describe, expect, it, vi } from "vitest";
import { checkSlackChannels } from "./slack-channel-check.js";

type Reply = { status?: number; retryAfter?: string; body: unknown };

function slack(...replies: Reply[]) {
  const queue = [...replies];
  return vi.fn(async (_url: string) => {
    const reply = queue.shift();
    if (!reply) {
      throw new Error("unexpected Slack call");
    }
    const status = reply.status ?? 200;
    return {
      ok: status < 400,
      status,
      statusText: "",
      headers: { get: () => reply.retryAfter ?? null },
      text: async () => (typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body)),
    };
  });
}

const page = (channels: unknown[], next_cursor = "") => ({
  body: { ok: true, channels, response_metadata: { next_cursor } },
});

const noSleep = async () => {};

describe("checkSlackChannels", () => {
  it("reports open, archived and private channels, and whether the bot is in each", async () => {
    const fetchImpl = slack(
      page(
        [
          { id: "C0000000A", name: "meeting-a", is_archived: false, is_member: false },
          { id: "C0000000B", name: "old-b", is_archived: true, is_member: false },
        ],
        "next",
      ),
      page([{ id: "C0000000C", name: "team-c", is_private: true, is_member: true }]),
    );
    await expect(
      checkSlackChannels("xoxb", ["team-c", "meeting-a", "old-b", "C0000000A"], fetchImpl, noSleep),
    ).resolves.toEqual([
      {
        channel: "team-c",
        state: "open",
        id: "C0000000C",
        name: "team-c",
        private: true,
        bot_in_channel: true,
      },
      {
        channel: "meeting-a",
        state: "open",
        id: "C0000000A",
        name: "meeting-a",
        private: false,
        bot_in_channel: false,
      },
      {
        channel: "old-b",
        state: "archived",
        id: "C0000000B",
        name: "old-b",
        private: false,
        bot_in_channel: false,
      },
      {
        channel: "C0000000A",
        state: "open",
        id: "C0000000A",
        name: "meeting-a",
        private: false,
        bot_in_channel: false,
      },
    ]);
    // One walk answers every name, however many were asked about.
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const query = new URL(fetchImpl.mock.calls[0][0]).searchParams;
    expect(query.get("types")).toBe("public_channel,private_channel");
    expect(query.get("exclude_archived")).toBe("false");
  });

  it("calls a missing name not visible, never nonexistent, and offers open channels like it", async () => {
    const fetchImpl = slack(
      page([
        { id: "C0000000A", name: "help-letter-request" },
        { id: "C0000000B", name: "help-letters-2019", is_archived: true },
        { id: "C0000000C", name: "help-social" },
      ]),
    );
    await expect(
      checkSlackChannels("xoxb", ["help-letters", "zebra"], fetchImpl, noSleep),
    ).resolves.toEqual([
      { channel: "help-letters", state: "not_visible", similar: ["help-letter-request"] },
      { channel: "zebra", state: "not_visible", similar: [] },
    ]);
  });

  it("waits out a rate limit, and gives up after three retries", async () => {
    const limited = { status: 429, retryAfter: "7", body: { ok: false, error: "ratelimited" } };
    const sleep = vi.fn(async () => {});
    await expect(
      checkSlackChannels(
        "xoxb",
        ["a-room"],
        slack(limited, page([{ id: "C0000000A", name: "a-room" }])),
        sleep,
      ),
    ).resolves.toMatchObject([{ state: "open" }]);
    expect(sleep).toHaveBeenCalledWith(7000);
    await expect(
      checkSlackChannels("xoxb", ["a"], slack(limited, limited, limited, limited), noSleep),
    ).rejects.toThrow("ratelimited");
  });

  it("fails rather than answering from a partial or unreadable channel list", async () => {
    const first = page([{ id: "C0000000A", name: "a-room" }], "same");
    await expect(
      checkSlackChannels(
        "xoxb",
        ["b-room"],
        slack(first, { body: { ok: false, error: "missing_scope" } }),
        noSleep,
      ),
    ).rejects.toThrow("missing_scope");
    await expect(
      checkSlackChannels("xoxb", ["b-room"], slack(first, first), noSleep),
    ).rejects.toThrow("repeated a pagination cursor");
    await expect(
      checkSlackChannels("xoxb", ["b-room"], slack({ body: "<html>" }), noSleep),
    ).rejects.toThrow("Slack channel lookup failed");
    await expect(
      checkSlackChannels("xoxb", ["b-room"], slack({ body: { ok: true } }), noSleep),
    ).rejects.toThrow("no channel list");
  });
});
