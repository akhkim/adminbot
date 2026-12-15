// POST /papers/{id}/duplicate-check over HTTP: an admin or the automation principal sends the
// fixed question once; nobody else can. The reply side is service.duplicate-check.test.ts.
import { rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AdminBotLabMemberInput } from "../contracts/actions.js";
import { createAdminBotMockService } from "./server.js";

const SERVICE_TOKEN = "test-service-token";
const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length) {
    await cleanups.pop()!();
  }
});

async function startLab() {
  const sent: Array<{ to: string; subject: string }> = [];
  const sensitiveInfoPath = path.join(
    os.tmpdir(),
    `adminbot-duplicate-check-${Date.now()}-${Math.random().toString(16).slice(2)}.md`,
  );
  const mock = createAdminBotMockService({
    serviceToken: SERVICE_TOKEN,
    sensitiveInfoPath,
    executor: {
      execute: async (proposal) => {
        if (proposal.type !== "duplicate_check.ask") {
          return { handled: false };
        }
        sent.push(proposal.proposed_payload as (typeof sent)[number]);
        return {
          handled: true,
          artifacts: { gmail_thread_id: "thread-1", rfc_message_id: "<ask-1@mail.gmail.com>" },
        };
      },
    },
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
  const seeded = mock.service.upsertLabMember({
    id: "dana",
    name: "Dana Example",
    privilege_level: "member",
    email: "dana@uni.example",
  } as AdminBotLabMemberInput);
  if (!seeded.ok) {
    throw new Error(seeded.error.message);
  }
  for (const [id, title] of [
    ["p-keep", "Measuring Evaluation Awareness"],
    ["p-dup", "Measuring Eval Awareness"],
  ]) {
    const paper = mock.service.upsertPaper({
      id,
      title,
      authors: ["Dana Example"],
      current_step: "submission",
    } as never);
    if (!paper.ok) {
      throw new Error(paper.error.message);
    }
  }
  return { baseUrl: `http://127.0.0.1:${address.port}`, sent };
}

async function post(baseUrl: string, body: unknown, token?: string) {
  const res = await fetch(`${baseUrl}/papers/p-keep/duplicate-check`, {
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

describe("POST /papers/{id}/duplicate-check", () => {
  it("sends the question once for the automation principal", async () => {
    const { baseUrl, sent } = await startLab();
    const body = { duplicate_id: "p-dup", member_id: "dana" };
    const first = await post(baseUrl, body, SERVICE_TOKEN);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ sent: true, already_asked: false });
    expect(sent).toEqual([expect.objectContaining({ to: "dana@uni.example" })]);

    const again = await post(baseUrl, body, SERVICE_TOKEN);
    expect(again.body).toMatchObject({ action_id: first.body.action_id, already_asked: true });
    expect(sent).toHaveLength(1);
  });

  it("refuses an anonymous caller and a missing pair", async () => {
    const { baseUrl, sent } = await startLab();
    expect((await post(baseUrl, { duplicate_id: "p-dup", member_id: "dana" })).status).toBe(401);
    expect((await post(baseUrl, { member_id: "dana" }, SERVICE_TOKEN)).status).toBe(400);
    expect(sent).toEqual([]);
  });
});
