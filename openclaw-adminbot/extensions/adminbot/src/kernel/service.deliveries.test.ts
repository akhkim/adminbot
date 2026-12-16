// Delivery records and automatic retry for outbound sends (kernel/deliveries.ts).
//
// Every provider is mocked; ids are synthetic. The rule under test throughout: a send that may have
// gone out is never sent again until the provider has been asked and said it is not there.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdminBotDelivery } from "../contracts/deliveries.js";
import { createDeliveryVerifier, failureMayHaveSent, type DeliveryVerifier } from "./deliveries.js";
import { AdminBotService } from "./service.js";

type Step = { kind: "ok"; artifacts?: Record<string, string> } | { kind: "throw"; message: string };

const SENT_PROOF = { slack_channel: "D0SYNTH01", slack_ts: "1765900000.000100" };
const REFUSED = "openclaw message send failed (exit 1): ratelimited";
const KILLED =
  "openclaw message send timed out after 60s (SIGTERM); the message may have been sent";

function unwrap<T>(
  result: { ok: true; payload: T } | { ok: false; error: { message: string } },
): T {
  if (!result.ok) {
    throw new Error(result.error.message);
  }
  return result.payload;
}

function serviceWithSteps(steps: Step[]) {
  const execute = vi.fn(async () => {
    const step = steps.shift() ?? { kind: "ok" };
    if (step.kind === "throw") {
      throw new Error(step.message);
    }
    return { handled: true, ...(step.artifacts ? { artifacts: step.artifacts } : {}) };
  });
  const service = new AdminBotService(undefined, { executor: { execute } });
  unwrap(
    service.upsertLabMember({
      receives_nudges: true,
      id: "m-synth",
      name: "Synthetic Member",
      slack_user_id: "U0SYNTH01",
      email: "synthetic@example.invalid",
    }),
  );
  return { service, execute };
}

async function nudge(service: AdminBotService, channel: "slack" | "email" = "slack") {
  const result = unwrap(
    await service.sendMemberNudge(
      {
        channel,
        recipient_member_ids: ["m-synth"],
        message: "Please add your poster to the lab folder.",
        ...(channel === "email" ? { subject: "Poster reminder" } : {}),
      },
      "admin-1",
    ),
  );
  const actionId = result.deliveries?.[0]?.action_id;
  if (!actionId) {
    throw new Error("no send was attempted");
  }
  return actionId;
}

const later = (minutes: number) => new Date(Date.now() + minutes * 60_000);
const never: DeliveryVerifier = vi.fn(async () => {
  throw new Error("the verifier must not be called");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("delivery records", () => {
  it("records a delivered Slack send with the provider's ids and a permalink", async () => {
    const { service } = serviceWithSteps([{ kind: "ok", artifacts: SENT_PROOF }]);
    const actionId = await nudge(service);

    const record = service.getDelivery(actionId) as AdminBotDelivery;
    expect(record).toMatchObject({
      action_id: actionId,
      action_type: "member_nudge.send",
      channel: "slack",
      member_id: "m-synth",
      recipient: "U0SYNTH01",
      status: "delivered",
      attempt_count: 1,
      proof: {
        ...SENT_PROOF,
        slack_permalink: "https://slack.com/archives/D0SYNTH01/p1765900000000100",
      },
    });
    expect(record.attempts).toEqual([{ at: expect.any(String), outcome: "delivered" }]);
    const audit = service.listAuditEvents().find((event) => event.type === "delivery.sent");
    expect(audit?.details).toMatchObject({ channel: "slack", proof: SENT_PROOF });
  });

  it("records an email send's Gmail ids", async () => {
    const { service } = serviceWithSteps([
      {
        kind: "ok",
        artifacts: {
          gmail_message_id: "msg-synth",
          gmail_thread_id: "thr-synth",
          rfc_message_id: "<synth@example.invalid>",
        },
      },
    ]);
    const actionId = await nudge(service, "email");
    expect(service.getDelivery(actionId)).toMatchObject({
      channel: "email",
      recipient: "synthetic@example.invalid",
      status: "delivered",
      proof: {
        gmail_message_id: "msg-synth",
        gmail_thread_id: "thr-synth",
        rfc_message_id: "<synth@example.invalid>",
      },
    });
  });

  it("retries a refused send on the backoff and records the second attempt delivered", async () => {
    const { service, execute } = serviceWithSteps([
      { kind: "throw", message: REFUSED },
      { kind: "ok", artifacts: SENT_PROOF },
    ]);
    const actionId = await nudge(service);
    const failed = service.getDelivery(actionId) as AdminBotDelivery;
    expect(failed.status).toBe("retrying");
    expect(failed.needs_check).toBeUndefined();
    const wait = Date.parse(failed.next_attempt_at ?? "") - Date.now();
    expect(wait).toBeGreaterThan(100_000);
    expect(wait).toBeLessThanOrEqual(120_000);

    // Not yet due: nothing happens.
    expect((await service.runDeliveryRetries({ verify: never })).checked).toBe(0);

    const run = await service.runDeliveryRetries({ verify: never, now: later(3) });
    expect(run).toMatchObject({ checked: 1, retried: [actionId], delivered: [actionId] });
    expect(execute).toHaveBeenCalledTimes(2);
    expect(service.getDelivery(actionId)).toMatchObject({
      status: "delivered",
      attempt_count: 2,
      proof: SENT_PROOF,
    });
    expect(service.getProposal(actionId)?.status).toBe("executed");
    const types = service
      .listAuditEvents()
      .filter((event) => event.action_id === actionId && event.type.startsWith("delivery."))
      .map((event) => event.type);
    expect(types).toEqual(["delivery.failed", "delivery.retried", "delivery.sent"]);
  });

  it("never resends a timed-out send that Slack shows was posted", async () => {
    const { service, execute } = serviceWithSteps([{ kind: "throw", message: KILLED }]);
    const actionId = await nudge(service);
    expect(service.getDelivery(actionId)).toMatchObject({ status: "retrying", needs_check: true });

    const verify = vi.fn<DeliveryVerifier>(async () => ({ found: true, proof: SENT_PROOF }));
    const run = await service.runDeliveryRetries({ verify, now: later(3) });

    expect(run).toMatchObject({ verified_sent: [actionId], retried: [] });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(service.getDelivery(actionId)).toMatchObject({ status: "delivered", proof: SENT_PROOF });
    expect(service.getDelivery(actionId)?.needs_check).toBeUndefined();
    expect(service.listAuditEvents().some((event) => event.type === "delivery.reconciled")).toBe(
      true,
    );
    // Nothing is due any more.
    expect((await service.runDeliveryRetries({ verify, now: later(60) })).checked).toBe(0);
  });

  it("resends a lost send only after the provider says it is not there", async () => {
    const { service, execute } = serviceWithSteps([
      { kind: "throw", message: KILLED },
      { kind: "ok", artifacts: SENT_PROOF },
    ]);
    const actionId = await nudge(service);
    const verify = vi.fn<DeliveryVerifier>(async () => ({ found: false }));

    const run = await service.runDeliveryRetries({ verify, now: later(3) });

    expect(verify).toHaveBeenCalledTimes(1);
    expect(run).toMatchObject({ retried: [actionId], delivered: [actionId] });
    expect(execute).toHaveBeenCalledTimes(2);
    expect(service.getDelivery(actionId)?.attempts.map((attempt) => attempt.outcome)).toEqual([
      "unknown",
      "verified_absent",
      "delivered",
    ]);
  });

  it("gives up rather than resend when the provider cannot be asked", async () => {
    const { service, execute } = serviceWithSteps([{ kind: "throw", message: KILLED }]);
    const actionId = await nudge(service);

    const run = await service.runDeliveryRetries({ verify: async () => undefined, now: later(3) });

    expect(run.gave_up).toEqual([actionId]);
    expect(execute).toHaveBeenCalledTimes(1);
    const record = service.getDelivery(actionId);
    expect(record?.status).toBe("gave_up");
    expect(record?.last_error).toContain("not resent");
  });

  it("gives up after the configured number of retries", async () => {
    vi.stubEnv("ADMINBOT_DELIVERY_RETRY_DELAYS_SECONDS", "60,60");
    const { service, execute } = serviceWithSteps([
      { kind: "throw", message: REFUSED },
      { kind: "throw", message: REFUSED },
      { kind: "throw", message: REFUSED },
      { kind: "ok" },
    ]);
    const actionId = await nudge(service);
    await service.runDeliveryRetries({ verify: never, now: later(5) });
    const last = await service.runDeliveryRetries({ verify: never, now: later(10) });
    expect(last.gave_up).toEqual([actionId]);
    expect((await service.runDeliveryRetries({ verify: never, now: later(60) })).checked).toBe(0);

    expect(execute).toHaveBeenCalledTimes(3);
    expect(service.getDelivery(actionId)).toMatchObject({ status: "gave_up", attempt_count: 3 });
    expect(service.listAuditEvents().some((event) => event.type === "delivery.gave_up")).toBe(true);
  });

  it("does not retry a send Slack refused for good", async () => {
    const { service } = serviceWithSteps([
      { kind: "throw", message: "openclaw message send failed (exit 1): channel_not_found" },
    ]);
    const actionId = await nudge(service);
    expect(service.getDelivery(actionId)?.status).toBe("failed");
    expect((await service.runDeliveryRetries({ verify: never, now: later(60) })).checked).toBe(0);
  });

  it("lists by member, channel, status and date", async () => {
    const { service } = serviceWithSteps([
      { kind: "ok", artifacts: SENT_PROOF },
      { kind: "throw", message: REFUSED },
    ]);
    const first = await nudge(service);
    const second = await nudge(service);
    expect(service.listDeliveries().map((record) => record.action_id)).toEqual([second, first]);
    expect(service.listDeliveries({ status: "retrying" }).map((r) => r.action_id)).toEqual([
      second,
    ]);
    expect(service.listDeliveries({ member_id: "nobody" })).toEqual([]);
    expect(service.listDeliveries({ channel: "email" })).toEqual([]);
    expect(service.listDeliveries({ since: later(60).toISOString() })).toEqual([]);
  });
});

describe("failureMayHaveSent", () => {
  it("treats a timeout or bare exit as a maybe and a Slack refusal as not sent", () => {
    expect(failureMayHaveSent("slack", KILLED)).toBe(true);
    expect(failureMayHaveSent("slack", "openclaw message send failed (exit 1)")).toBe(true);
    expect(failureMayHaveSent("slack", REFUSED)).toBe(false);
    expect(failureMayHaveSent("slack", "openclaw executable was not found in the PATH")).toBe(
      false,
    );
  });
});

describe("createDeliveryVerifier", () => {
  const record: AdminBotDelivery = {
    action_id: "act-synth",
    action_type: "member_nudge.send",
    channel: "slack",
    recipient: "U0SYNTH01",
    status: "retrying",
    attempt_count: 1,
    attempts: [{ at: "2026-12-16T10:00:00.000Z", outcome: "unknown" }],
    created_at: "2026-12-16T10:00:00.000Z",
    updated_at: "2026-12-16T10:00:00.000Z",
  };
  const proposal = {
    proposed_payload: {
      channel: "slack",
      target: "U0SYNTH01",
      message: "Please add <https://example.invalid|your poster>.",
    },
  } as unknown as Parameters<DeliveryVerifier>[1];

  it("finds our own DM sent after the attempt with the same text", async () => {
    const verify = createDeliveryVerifier({
      readSlackConversation: async () =>
        ({
          channel: "D0SYNTH01",
          messages: [
            {
              ts: "1765879000.000001",
              at: "2026-12-16T09:00:00.000Z",
              text: "Please add https://example.invalid.",
              from_us: true,
            },
            {
              ts: "1765879300.000100",
              at: "2026-12-16T10:00:20.000Z",
              text: "Please add <https://example.invalid|your poster>.",
              from_us: true,
            },
          ],
        }) as never,
    });
    expect(await verify(record, proposal)).toEqual({
      found: true,
      proof: {
        slack_channel: "D0SYNTH01",
        slack_ts: "1765879300.000100",
        slack_permalink: "https://slack.com/archives/D0SYNTH01/p1765879300000100",
      },
    });
  });

  it("reports absent when only older or other people's messages are there", async () => {
    const verify = createDeliveryVerifier({
      readSlackConversation: async () =>
        ({
          channel: "D0SYNTH01",
          messages: [
            {
              ts: "1",
              at: "2026-12-15T10:00:00.000Z",
              text: "Please add https://example.invalid.",
              from_us: true,
            },
            {
              ts: "2",
              at: "2026-12-16T10:05:00.000Z",
              text: "Please add https://example.invalid.",
              from_us: false,
            },
          ],
        }) as never,
    });
    expect(await verify(record, proposal)).toEqual({ found: false });
  });

  it("cannot check without a reader", async () => {
    expect(await createDeliveryVerifier({})(record, proposal)).toBeUndefined();
  });
});
