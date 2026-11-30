import { describe, expect, it } from "vitest";
import {
  createGogMailThreadReader,
  groupThreads,
  mailSearchQuery,
  parseMessages,
  replyCounterparty,
} from "./gmail-threads.js";

const OWN = new Set(["bot@lab.example"]);

const ROWS = [
  {
    id: "m2",
    threadId: "t1",
    from: "Ada Example <ada@example.com>",
    to: "bot@lab.example",
    subject: "Re: Guide",
    internalDate: String(Date.parse("2026-11-02T00:00:00Z")),
    body: "<<<untrusted>>>\nThanks!\n<<</untrusted>>>",
  },
  {
    id: "m1",
    threadId: "t1",
    from: "bot@lab.example",
    to: "ada@example.com",
    subject: "Guide",
    internalDate: String(Date.parse("2026-11-01T00:00:00Z")),
    body: "Welcome",
  },
  {
    id: "m3",
    threadId: "t2",
    payload: {
      headers: [
        { name: "From", value: "bot@lab.example" },
        { name: "To", value: '"Example, Ada" <ada@example.com>, other@example.com' },
        { name: "Subject", value: "Nudge" },
        { name: "Date", value: "Tue, 03 Nov 2026 10:00:00 +0000" },
      ],
    },
  },
];

describe("gmail threads", () => {
  it("builds a search from well-formed addresses only", () => {
    expect(mailSearchQuery(["Ada@Example.com", "ada@example.com", "x OR from:*", ""])).toBe(
      "{from:ada@example.com to:ada@example.com cc:ada@example.com} newer_than:365d",
    );
    expect(mailSearchQuery(["not an address"])).toBeUndefined();
  });

  it("parses rows, marks our own mail and strips the untrusted fence", () => {
    const messages = parseMessages(JSON.stringify(ROWS), OWN);
    expect(messages.map((m) => [m.id, m.from, m.from_us])).toEqual([
      ["m2", "ada@example.com", false],
      ["m1", "bot@lab.example", true],
      ["m3", "bot@lab.example", true],
    ]);
    expect(messages[0]?.body).toBe("Thanks!");
    expect(messages[2]?.to).toEqual(["ada@example.com", "other@example.com"]);
    expect(messages[2]?.date).toBe("2026-11-03T10:00:00.000Z");
  });

  it("groups threads newest first and orders each thread oldest first", () => {
    const threads = groupThreads(parseMessages(JSON.stringify(ROWS), OWN));
    expect(threads.map((t) => t.id)).toEqual(["t2", "t1"]);
    expect(threads[1]?.messages.map((m) => m.id)).toEqual(["m1", "m2"]);
    expect(threads[1]?.subject).toBe("Guide");
  });

  it("replies to the writer, or to whom we last wrote", () => {
    const [t2, t1] = groupThreads(parseMessages(JSON.stringify(ROWS), OWN));
    expect(t1 && replyCounterparty(t1)).toBe("ada@example.com");
    expect(t2 && replyCounterparty(t2)).toBe("ada@example.com");
  });

  it("rejects output that is not JSON", () => {
    expect(() => parseMessages("oops", OWN)).toThrow(/not JSON/u);
  });

  it("runs gog read-only on the exact search command", async () => {
    const calls: string[][] = [];
    const read = createGogMailThreadReader({
      env: { GOG_ACCOUNT: "bot@lab.example" },
      capture: async (args) => {
        calls.push(args);
        return "[]";
      },
    });
    expect(await read(["ada@example.com"])).toEqual([]);
    expect(calls[0]).toEqual(
      expect.arrayContaining(["--readonly", "--wrap-untrusted", "gmail.messages.search"]),
    );
    expect(calls[0]).not.toContain("send");
    expect(await read([])).toEqual([]);
    expect(calls).toHaveLength(1);
  });
});
