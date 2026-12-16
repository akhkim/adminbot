import { describe, expect, it, vi } from "vitest";
import type { AdminBotStoredProposal } from "../contracts/actions.js";
import { AdminBotService } from "../kernel/service.js";
import {
  createAdminBotMessageExecutor,
  formatOpenClawMessageError,
  slackMessageRef,
} from "./message.js";

function proposal(
  type: AdminBotStoredProposal["type"],
  proposedPayload: Record<string, unknown>,
): AdminBotStoredProposal {
  const result = new AdminBotService().createProposal({
    type,
    summary: `Test ${type}`,
    proposed_payload: proposedPayload,
  });
  if (!result.ok) {
    throw new Error(result.error.message);
  }
  return result.payload;
}

describe("createAdminBotMessageExecutor", () => {
  it("maps paper nudge proposals to the OpenClaw message send CLI", async () => {
    const run = vi.fn(async () => {});
    const executor = createAdminBotMessageExecutor({
      commandArgsPrefix: ["openclaw.mjs"],
      run,
    });

    await expect(
      executor.execute(
        proposal("paper_publish.nudge_author", {
          tool: "message",
          action: "send",
          channel: "slack",
          target: "user:U123",
          message: "Please nudge the authors.",
        }),
      ),
    ).resolves.toEqual({ handled: true });

    expect(run).toHaveBeenCalledWith([
      "openclaw.mjs",
      "message",
      "send",
      "--channel",
      "slack",
      "--target",
      "user:U123",
      "--message",
      "Please nudge the authors.",
      "--json",
    ]);
  });

  it("sends poster print reminders and print lists as a Slack DM", async () => {
    const run = vi.fn(async () => {});
    const executor = createAdminBotMessageExecutor({ run });
    await expect(
      executor.execute(
        proposal("poster_print.notify", {
          tool: "message",
          action: "send",
          channel: "slack",
          target: "user:URAHUL",
          message: "3 posters to print for Paris.",
        }),
      ),
    ).resolves.toEqual({ handled: true });
    expect(run).toHaveBeenCalledWith(
      expect.arrayContaining([
        "--target",
        "user:URAHUL",
        "--message",
        "3 posters to print for Paris.",
      ]),
    );
  });

  it("maps Slack-channel member nudges to the OpenClaw message send CLI", async () => {
    const run = vi.fn(async () => {});
    const executor = createAdminBotMessageExecutor({ commandArgsPrefix: ["openclaw.mjs"], run });

    await expect(
      executor.execute(
        proposal("member_nudge.send", {
          channel: "slack",
          tool: "message",
          action: "send",
          target: "U123",
          message: "Reminder: submit your update.",
        }),
      ),
    ).resolves.toEqual({ handled: true });

    expect(run).toHaveBeenCalledWith([
      "openclaw.mjs",
      "message",
      "send",
      "--channel",
      "slack",
      "--target",
      "U123",
      "--message",
      "Reminder: submit your update.",
      "--json",
    ]);
  });

  it("declines email-channel member nudges so gog-executor handles them instead", async () => {
    const run = vi.fn(async () => {});
    const executor = createAdminBotMessageExecutor({ run });

    await expect(
      executor.execute(
        proposal("member_nudge.send", {
          channel: "email",
          to: "person@example.test",
          subject: "Hi",
          body: "Hello",
        }),
      ),
    ).resolves.toEqual({ handled: false });
    expect(run).not.toHaveBeenCalled();
  });

  it("declines unrelated actions and rejects incomplete message payloads", async () => {
    const run = vi.fn(async () => {});
    const executor = createAdminBotMessageExecutor({ run });

    await expect(executor.execute(proposal("email.send", { message: "hello" }))).resolves.toEqual({
      handled: false,
    });
    await expect(
      executor.execute(proposal("slack.send_message", { target: "user:U123" })),
    ).rejects.toThrow("proposed_payload.message is required");
    expect(run).not.toHaveBeenCalled();
  });
});

describe("slackMessageRef", () => {
  it("keeps the sent message's ts and DM channel from the CLI's JSON", () => {
    expect(
      slackMessageRef(
        JSON.stringify({
          action: "send",
          channel: "slack",
          messageId: "1765800000.000100",
          payload: { result: { channelId: "D0DANA" } },
        }),
      ),
    ).toEqual({ slack_ts: "1765800000.000100", slack_channel: "D0DANA" });
    expect(
      slackMessageRef(JSON.stringify({ payload: { result: { messageId: "1765800000.000100" } } })),
    ).toEqual({ slack_ts: "1765800000.000100" });
  });

  it("keeps nothing it cannot read as a Slack ts", () => {
    expect(slackMessageRef(undefined)).toBe(undefined);
    expect(slackMessageRef("sent!")).toBe(undefined);
    expect(slackMessageRef(JSON.stringify({ messageId: "abc" }))).toBe(undefined);
    expect(
      slackMessageRef(
        JSON.stringify({ messageId: "1.2", payload: { result: { channelId: "../x" } } }),
      ),
    ).toEqual({ slack_ts: "1.2" });
  });
});

describe("formatOpenClawMessageError", () => {
  it("says a send killed at the timeout may have been posted", () => {
    // What execFile hands back when it kills the child: the launcher's own exit 1, or the signal.
    for (const error of [
      { killed: true, code: 1, signal: null, stderr: "" },
      { killed: true, code: null, signal: "SIGTERM", stderr: "" },
    ]) {
      expect(formatOpenClawMessageError(error)).toBe(
        `openclaw message send timed out after 60s (${error.signal ?? "killed"}); the message may have been sent`,
      );
    }
  });

  it("keeps the exit code and stderr of an ordinary failure", () => {
    expect(
      formatOpenClawMessageError({ killed: false, code: 1, signal: null, stderr: "ratelimited\n" }),
    ).toBe("openclaw message send failed (exit 1): ratelimited");
  });
});
