// POST /nudges/slack-reactions/run over HTTP: only the automation principal or an admin reads the
// reactions, it previews unless told otherwise, and a server with no Slack token says so.
import { rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SlackReactionReader } from "../connectors/slack-conversations.js";
import { createAdminBotMockService } from "./server.js";

const SERVICE_TOKEN = "test-service-token";
const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length) {
    await cleanups.pop()!();
  }
});

async function startLab(reader?: SlackReactionReader) {
  const sensitiveInfoPath = path.join(
    os.tmpdir(),
    `adminbot-slack-reactions-${Date.now()}-${Math.random().toString(16).slice(2)}.md`,
  );
  const mock = createAdminBotMockService({
    serviceToken: SERVICE_TOKEN,
    sensitiveInfoPath,
    ...(reader ? { readSlackReactions: reader } : {}),
  });
  await new Promise<void>((resolve, reject) => {
    mock.server.once("error", reject);
    mock.server.listen(0, "127.0.0.1", () => {
      mock.server.off("error", reject);
      resolve();
    });
  });
  cleanups.push(async () => {
    await new Promise<void>((resolve, reject) =>
      mock.server.close((error) => (error ? reject(error) : resolve())),
    );
    mock.close();
    await rm(sensitiveInfoPath, { force: true });
  });
  const address = mock.server.address();
  if (!address || typeof address === "string") {
    throw new Error("missing service address");
  }
  return `http://127.0.0.1:${address.port}`;
}

async function run(baseUrl: string, body: unknown, token?: string) {
  const res = await fetch(`${baseUrl}/nudges/slack-reactions/run`, {
    method: "POST",
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

describe("POST /nudges/slack-reactions/run", () => {
  it("previews by default for the automation principal", async () => {
    const baseUrl = await startLab(vi.fn(async () => []));
    const result = await run(baseUrl, {}, SERVICE_TOKEN);
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ dry_run: true, checked: 0, answers: [] });
  });

  it("refuses an anonymous or wrong-token caller without reading Slack", async () => {
    const reader = vi.fn(async () => []);
    const baseUrl = await startLab(reader);
    expect((await run(baseUrl, { dry_run: false })).status).toBe(401);
    expect((await run(baseUrl, { dry_run: false }, "wrong-token")).status).toBe(401);
    expect(reader).not.toHaveBeenCalled();
  });

  it("answers 503 when the server has no Slack reader", async () => {
    const baseUrl = await startLab();
    expect((await run(baseUrl, {}, SERVICE_TOKEN)).status).toBe(503);
  });
});
