import { describe, expect, it, vi } from "vitest";
import { createPublicChannelInactivityReader } from "./slack-public-channels.js";

const NOW = new Date("2026-06-01T00:00:00.000Z");
const OLDEST = new Date("2026-04-27T00:00:00.000Z");
const ts = (iso: string) => (new Date(iso).getTime() / 1000).toFixed(6);
const IN_WINDOW = ts("2026-05-20T00:00:00.000Z");
const BEFORE_WINDOW = ts("2026-03-01T00:00:00.000Z");

type Route = (params: URLSearchParams) => Record<string, unknown> | { status: number };

function slack(routes: Record<string, Route>) {
  const calls: string[] = [];
  const fetchImpl = vi.fn(async (input: string | URL) => {
    const url = new URL(String(input));
    const method = url.pathname.replace("/api/", "");
    calls.push(`${method}:${url.searchParams.get("channel") ?? ""}`);
    const route = routes[method];
    const body = route ? route(url.searchParams) : { ok: false, error: "unknown_method" };
    const status = "status" in body && typeof body.status === "number" ? body.status : 200;
    return {
      ok: status === 200,
      status,
      statusText: "",
      headers: { get: (name: string) => (name === "retry-after" ? "2" : null) },
      text: async () => JSON.stringify(body),
    };
  });
  return { fetchImpl, calls };
}

const baseRoutes: Record<string, Route> = {
  "auth.test": () => ({ ok: true, team_id: "THOME001" }),
  "users.list": () => ({
    ok: true,
    members: [
      { id: "UQUIET01", team_id: "THOME001", profile: { first_name: "Quinn" } },
      { id: "UTALK001", team_id: "THOME001" },
      { id: "UREPLY01", team_id: "THOME001" },
      { id: "UJOIN001", team_id: "THOME001" },
      { id: "UBOT0001", team_id: "THOME001", is_bot: true },
      { id: "UGONE001", team_id: "THOME001", deleted: true },
      { id: "UOTHER01", team_id: "TOTHER01" },
    ],
  }),
  "users.info": (params) =>
    params.get("user") === "WCONNECT"
      ? { ok: true, user: { id: "WCONNECT" } }
      : { ok: false, error: "user_not_found" },
  "conversations.list": () => ({
    ok: true,
    channels: [
      { id: "CPAPERS01", name: "papers", is_member: true },
      { id: "CGENERAL1", name: "general", is_general: true, is_member: true },
      { id: "CNOTIN001", name: "not-joined", is_member: false },
      { id: "CBROKEN01", name: "broken", is_member: true },
    ],
  }),
  "conversations.members": (params) =>
    params.get("channel") === "CBROKEN01"
      ? { ok: false, error: "ratelimited" }
      : {
          ok: true,
          members: ["UQUIET01", "UTALK001", "UREPLY01", "UJOIN001", "WCONNECT", "UMISSING"],
        },
  "conversations.history": () => ({
    ok: true,
    messages: [
      { ts: IN_WINDOW, user: "UTALK001" },
      { ts: IN_WINDOW, user: "UJOIN001", subtype: "channel_join" },
      { ts: BEFORE_WINDOW, user: "UQUIET01", reply_count: 2, latest_reply: IN_WINDOW },
    ],
  }),
  "conversations.replies": () => ({
    ok: true,
    messages: [{ ts: IN_WINDOW, user: "UREPLY01" }],
  }),
};

describe("createPublicChannelInactivityReader", () => {
  it("reads posts, thread replies, joins and account kinds without guessing", async () => {
    const { fetchImpl } = slack(baseRoutes);
    const read = createPublicChannelInactivityReader(
      { SLACK_BOT_TOKEN: "xoxb-synthetic" },
      fetchImpl,
      async () => {},
    );
    const snapshot = await read({ oldest: OLDEST, now: NOW });
    expect(snapshot.window_start).toBe(OLDEST.toISOString());
    const papers = snapshot.channels.find((channel) => channel.id === "CPAPERS01");
    expect(papers).toMatchObject({
      history_complete: true,
      is_general: false,
      last_posted_at: {
        UTALK001: "2026-05-20T00:00:00.000Z",
        UREPLY01: "2026-05-20T00:00:00.000Z",
      },
      joined_at: { UJOIN001: "2026-05-20T00:00:00.000Z" },
    });
    // The thread parent is older than the window: it is not activity, only its reply is.
    expect(papers?.last_posted_at.UQUIET01).toBeUndefined();
    expect(snapshot.channels.find((c) => c.id === "CGENERAL1")?.is_general).toBe(true);
    expect(snapshot.channels.find((c) => c.id === "CNOTIN001")).toMatchObject({
      history_complete: false,
      history_error: expect.stringContaining("not a member"),
    });
    expect(snapshot.channels.find((c) => c.id === "CBROKEN01")).toMatchObject({
      history_complete: false,
      history_error: expect.stringContaining("ratelimited"),
    });
    expect(snapshot.accounts).toMatchObject({
      UQUIET01: { external: false, is_bot: false, deleted: false, first_name: "Quinn" },
      UBOT0001: { is_bot: true },
      UGONE001: { deleted: true },
      UOTHER01: { external: true },
      WCONNECT: { external: true },
    });
    expect(snapshot.accounts.UMISSING).toBeUndefined();
  });

  it("waits out a rate limit and retries", async () => {
    let limited = true;
    const { fetchImpl } = slack({
      ...baseRoutes,
      "conversations.history": () => {
        if (limited) {
          limited = false;
          return { status: 429 };
        }
        return { ok: true, messages: [] };
      },
    });
    const sleep = vi.fn(async () => {});
    const read = createPublicChannelInactivityReader(
      { SLACK_BOT_TOKEN: "xoxb-synthetic" },
      fetchImpl,
      sleep,
    );
    const snapshot = await read({ oldest: OLDEST, now: NOW });
    expect(sleep).toHaveBeenCalledWith(2000);
    expect(snapshot.channels.find((c) => c.id === "CPAPERS01")?.history_complete).toBe(true);
  });

  it("aborts the whole read when the user or channel list fails", async () => {
    const { fetchImpl } = slack({
      ...baseRoutes,
      "conversations.list": () => ({ ok: false, error: "missing_scope" }),
    });
    const read = createPublicChannelInactivityReader(
      { SLACK_BOT_TOKEN: "xoxb-synthetic" },
      fetchImpl,
      async () => {},
    );
    await expect(read({ oldest: OLDEST, now: NOW })).rejects.toThrow(/missing_scope/u);
  });
});
