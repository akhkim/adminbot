// POST /papers/social-drafts/auto/run: who may start it, and that a preview is only a preview.
import { rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAdminBotMockService } from "./server.js";

const TOKEN = "test-service-token";
const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
});

async function start() {
  const sensitiveInfoPath = path.join(os.tmpdir(), `adminbot-auto-social-${Date.now()}.md`);
  const calls: string[] = [];
  const paper = { title: "Counting Causes", authors: [], abstract: "Evidence." };
  const mock = createAdminBotMockService({
    serviceToken: TOKEN,
    sensitiveInfoPath,
    readArxivPdfBase64: async () => "YXJ4aXY=",
    linkedInDraftRunner: async () => {
      calls.push("linkedin");
      return { paper, text: "A draft.", model: "test/model", issues: [], authors: [] };
    },
    xDraftRunner: async () => {
      calls.push("x");
      return {
        paper,
        posts: [{ text: "1/2 Question" }, { text: "2/2 Finding" }],
        model: "test/model",
        issues: [],
        authors: [],
      };
    },
  });
  await new Promise<void>((resolve) => {
    mock.server.listen(0, "127.0.0.1", resolve);
  });
  cleanups.push(async () => {
    await new Promise((resolve) => {
      mock.server.close(resolve);
    });
    mock.close();
    await rm(sensitiveInfoPath, { force: true });
  });
  const now = new Date();
  const month = `${now.getUTCFullYear() % 100}${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  mock.service.upsertPaper({
    id: "auto-social-paper",
    title: "Counting Causes",
    authors: ["Nobody On The Roster"],
    artifacts: { arxiv_url: `https://arxiv.org/abs/${month}.00001` },
  } as never);
  const port = (mock.server.address() as AddressInfo).port;
  const run = async (query = "", token: string | undefined = TOKEN) => {
    const response = await fetch(`http://127.0.0.1:${port}/papers/social-drafts/auto/run${query}`, {
      method: "POST",
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  return { run, calls };
}

describe("POST /papers/social-drafts/auto/run", () => {
  it("refuses a caller who is not signed in", async () => {
    const { run, calls } = await start();
    expect((await run("", "")).status).toBe(401);
    expect(calls).toEqual([]);
  });

  it("previews without calling the model, then writes the drafts", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "synthetic");
    const { run, calls } = await start();
    const preview = await run("?dry_run=1");
    expect(preview).toMatchObject({ status: 200, body: { outcome: "preview" } });
    expect(calls).toEqual([]);
    const real = await run();
    expect(real).toMatchObject({ status: 200, body: { outcome: "ran" } });
    expect(calls).toEqual(expect.arrayContaining(["linkedin", "x"]));
  });

  it("does nothing without the model key", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "");
    const { run, calls } = await start();
    expect((await run()).body.outcome).toBe("not_configured");
    expect(calls).toEqual([]);
  });
});
