import { describe, expect, it, vi } from "vitest";
import {
  createAdminBotOnboardingSender,
  createSlackConnectOnboardingInviter,
} from "./guide-sender.js";

describe("createSlackConnectOnboardingInviter", () => {
  it("invites into the channel it is given, and the configured one otherwise", async () => {
    const inviteToSlackConnect = vi.fn(async () => ({ url: "https://join.slack.example/x" }));
    const invite = createSlackConnectOnboardingInviter(
      { inviteToSlackConnect, defaultSlackChannelId: "C-FRIENDS" },
      {},
    );
    expect(await invite("ext@other.example", "random-active")).toMatchObject({
      ok: true,
      channel_id: "random-active",
    });
    expect(await invite("ext@other.example")).toMatchObject({ ok: true, channel_id: "C-FRIENDS" });
    expect(inviteToSlackConnect.mock.calls).toEqual([
      [{ email: "ext@other.example", channelId: "random-active" }],
      [{ email: "ext@other.example", channelId: "C-FRIENDS" }],
    ]);
  });
});

it("uses the approved Slack address for channel invites and caching only", async () => {
  const invite = vi.fn(async () => ({ url: "https://join.slack.example/x" }));
  const mail = vi.fn(async () => {});
  const cache = { get: vi.fn(), save: vi.fn() };
  const send = createAdminBotOnboardingSender({
    env: {
      ADMINBOT_SLACK_INVITE_URL: "https://join.slack.example/test",
      ADMINBOT_CONTACT_EMAILS: "admin@lab.test",
      ADMINBOT_BOT_EMAIL: "bot@lab.test",
    } as NodeJS.ProcessEnv,
    inviteToSlackConnect: invite,
    slackConnectInviteCache: cache,
    sendEmail: mail,
  });
  const result = await send({
    template_id: "slightly_better_than_emails",
    name: "Pat Example",
    email: "pat@lab.test",
    slack_email: "chat@lab.test",
    slack_channel_id: "C-FRIENDS",
    slack_project_channels: ["proj-example"],
    values: {
      contact_name: "Alex",
      deliverable: "Report",
      project_channel_or_meeting: "proj-example",
      project_or_context: "Example",
      timeline: "Next week",
    },
  });
  expect(result.ok, JSON.stringify(result)).toBe(true);
  expect(cache.get).toHaveBeenCalledWith("chat@lab.test", "C-FRIENDS");
  expect(cache.save).toHaveBeenCalledWith(expect.objectContaining({ email: "chat@lab.test" }));
  for (const channelId of ["C-FRIENDS", "proj-example"]) {
    expect(invite).toHaveBeenCalledWith({ email: "chat@lab.test", channelId });
  }
  expect(mail).toHaveBeenCalledWith(expect.objectContaining({ to: "pat@lab.test" }));
});
