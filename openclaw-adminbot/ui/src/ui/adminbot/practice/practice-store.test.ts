import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../auth/session.ts", () => ({
  loadStoredMemberSession: () => ({ sessionToken: "t" }),
  resolveAdminBotBaseUrl: () => "https://lab.test/api",
}));

const { describeRecipients, resetPracticeStoreForTests, setPracticeFetch } = await import(
  "./practice-store.ts"
);

afterEach(() => resetPracticeStoreForTests());

const roster = {
  members: [
    { id: "ada", name: "Ada Example", email: "ada@example.test" },
    { id: "mina", name: "Mina Example" },
  ],
};

describe("describeRecipients", () => {
  it("names member ids from one roster call and leaves anything else alone", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(roster), { status: 200 }));
    setPracticeFetch(fetchImpl as unknown as typeof fetch);
    expect(await describeRecipients(["ada", "mina", "x@example.test"])).toEqual([
      "Ada Example <ada@example.test>",
      "Mina Example",
      "x@example.test",
    ]);
    await describeRecipients(["ada"]);
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(String((fetchImpl.mock.calls[0] as unknown[])[0])).toBe(
      "https://lab.test/api/lab/members?view=summary",
    );
  });

  it("keeps the ids when the roster cannot be read, and tries again next time", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(new Response("{}", { status: 403 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(roster), { status: 200 }));
    setPracticeFetch(fetchImpl as unknown as typeof fetch);
    expect(await describeRecipients(["ada"])).toEqual(["ada"]);
    expect(await describeRecipients(["ada"])).toEqual(["Ada Example <ada@example.test>"]);
  });
});
