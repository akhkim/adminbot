// The delivery read routes: maintainers only (an admin is refused), the filters, one record, the
// provider check, and the retry the server runs on its own timer. The executor is mocked; nothing
// is sent anywhere.
import { afterEach, describe, expect, it, vi } from "vitest";
import { withCompleteProfile } from "../contracts/profile-completion.test-helpers.js";
import { createAdminBotMockService } from "./server.js";

const SERVICE_TOKEN = "test-service-token";
const running: Array<ReturnType<typeof createAdminBotMockService>> = [];

afterEach(async () => {
  vi.useRealTimers();
  for (const mock of running.splice(0)) {
    await new Promise<void>((resolve) => {
      mock.server.close(() => resolve());
    });
    mock.close();
  }
});

const jsonHeaders = { "Content-Type": "application/json" };

async function start() {
  const mock = createAdminBotMockService({
    serviceToken: SERVICE_TOKEN,
    bootstrapMaintainerIds: [],
    calendarInviteRunner: async () => {},
    accountApprovedEmailRunner: async () => {},
    executor: {
      execute: async () => ({
        handled: true,
        artifacts: { slack_channel: "D0SYNTH01", slack_ts: "1765879300.000100" },
      }),
    },
    readSlackConversation: async () =>
      ({
        channel: "D0SYNTH01",
        messages: [
          {
            ts: "1765879300.000100",
            at: new Date().toISOString(),
            text: "Synthetic nudge",
            from_us: true,
          },
        ],
      }) as never,
  });
  running.push(mock);
  await new Promise<void>((resolve) => {
    mock.server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = mock.server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${port}`;
  const seed = (id: string, privilege: "maintainer" | "admin" | "member") => {
    const result = mock.service.upsertLabMember(
      withCompleteProfile({
        id,
        name: `Synthetic ${id}`,
        email: `${id}@example.test`,
        privilege_level: privilege,
        receives_nudges: true,
        slack_user_id: `U0${id.toUpperCase()}`,
      }),
    );
    if (!result.ok) {
      throw new Error(result.error.message);
    }
  };
  const login = async (memberId: string) => {
    const email = `${memberId}@example.test`;
    await fetch(`${baseUrl}/auth/claim`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ member_id: memberId, email, password: "correcthorse" }),
    });
    const pending = (await (
      await fetch(`${baseUrl}/auth/registrations?status=pending`, {
        headers: { Authorization: `Bearer ${SERVICE_TOKEN}` },
      })
    ).json()) as { registrations: Array<{ id: string; member_id?: string }> };
    const registration = pending.registrations.find((entry) => entry.member_id === memberId);
    if (!registration) {
      throw new Error(`no pending registration for ${memberId}`);
    }
    const approved = await mock.auth.approveRegistration(registration.id, "seed-admin");
    if (!approved.ok) {
      throw new Error(approved.error.message);
    }
    const res = await fetch(`${baseUrl}/auth/login`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ email, password: "correcthorse" }),
    });
    const token = ((await res.json()) as { session_token: string }).session_token;
    return { Authorization: `Bearer ${token}` };
  };
  seed("root", "maintainer");
  seed("ada", "admin");
  seed("synth", "member");
  const maintainer = await login("root");
  const admin = await login("ada");
  const sent = await mock.service.sendMemberNudge(
    { channel: "slack", recipient_member_ids: ["synth"], message: "Synthetic nudge" },
    "admin-1",
  );
  const actionId = (sent.ok ? sent.payload.deliveries?.[0]?.action_id : undefined) ?? "";
  return { baseUrl, actionId, maintainer, admin };
}

describe("delivery routes", () => {
  it("refuses an unauthenticated caller, an admin and the service token", async () => {
    const { baseUrl, actionId, admin } = await start();
    expect((await fetch(`${baseUrl}/deliveries`)).status).toBe(401);
    expect((await fetch(`${baseUrl}/deliveries`, { headers: admin })).status).toBe(403);
    expect((await fetch(`${baseUrl}/deliveries/${actionId}`, { headers: admin })).status).toBe(403);
    expect(
      (await fetch(`${baseUrl}/deliveries/${actionId}/verify`, { method: "POST", headers: admin }))
        .status,
    ).toBe(403);
    expect(
      (
        await fetch(`${baseUrl}/deliveries`, {
          headers: { Authorization: `Bearer ${SERVICE_TOKEN}` },
        })
      ).status,
    ).toBe(403);
  });

  it("lets a maintainer list, filter and read one record", async () => {
    const { baseUrl, actionId, maintainer } = await start();
    expect(actionId).not.toBe("");
    const list = await fetch(`${baseUrl}/deliveries?status=delivered&since=2026-01-01`, {
      headers: maintainer,
    });
    expect(list.status).toBe(200);
    const body = (await list.json()) as { deliveries: Array<{ action_id: string }> };
    expect(body.deliveries.map((row) => row.action_id)).toEqual([actionId]);

    const none = (await (
      await fetch(`${baseUrl}/deliveries?status=failed`, { headers: maintainer })
    ).json()) as { deliveries: unknown[] };
    expect(none.deliveries).toEqual([]);
    expect(
      (await fetch(`${baseUrl}/deliveries?status=bogus`, { headers: maintainer })).status,
    ).toBe(400);

    const one = await fetch(`${baseUrl}/deliveries/${actionId}`, { headers: maintainer });
    expect(one.status).toBe(200);
    expect(await one.json()).toMatchObject({
      action_id: actionId,
      status: "delivered",
      proof: { slack_ts: "1765879300.000100" },
    });
    expect((await fetch(`${baseUrl}/deliveries/act_missing`, { headers: maintainer })).status).toBe(
      404,
    );
  });

  it("lets a maintainer check a send against the Slack DM", async () => {
    const { baseUrl, actionId, maintainer } = await start();
    const verified = await fetch(`${baseUrl}/deliveries/${actionId}/verify`, {
      method: "POST",
      headers: maintainer,
    });
    expect(verified.status).toBe(200);
    expect(await verified.json()).toMatchObject({ found: true, status: "delivered" });
  });
});

describe("automatic delivery retry", () => {
  it("resends a failed Slack send on the server's own timer, with no request", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "Date"] });
    let calls = 0;
    const mock = createAdminBotMockService({
      serviceToken: SERVICE_TOKEN,
      deliveryRetryIntervalMs: 60 * 1000,
      executor: {
        execute: async () => {
          calls += 1;
          if (calls === 1) {
            throw new Error("openclaw message send failed (exit 1): ratelimited");
          }
          return {
            handled: true,
            artifacts: { slack_channel: "D0SYNTH01", slack_ts: "1765879300.000200" },
          };
        },
      },
    });
    running.push(mock);
    mock.service.upsertLabMember({
      receives_nudges: true,
      id: "m-synth",
      name: "Synthetic Member",
      slack_user_id: "U0SYNTH01",
    });
    const sent = await mock.service.sendMemberNudge(
      { channel: "slack", recipient_member_ids: ["m-synth"], message: "Synthetic nudge" },
      "admin-1",
    );
    const actionId = (sent.ok ? sent.payload.deliveries?.[0]?.action_id : undefined) ?? "";
    expect(mock.service.getDelivery(actionId)).toMatchObject({ status: "retrying" });

    // The first backoff is two minutes; the timer looks every minute.
    await vi.advanceTimersByTimeAsync(3 * 60 * 1000);
    await vi.waitFor(() => {
      expect(mock.service.getDelivery(actionId)).toMatchObject({
        status: "delivered",
        attempt_count: 2,
      });
    });
    expect(calls).toBe(2);
  });
});
