// The before_dispatch hook for an admin's plain-language field update in a Slack DM.
//
// "Ada is now on leave" is sent to the AdminBot service, which answers with the diff and keeps the
// plan; an exact "yes" or "no" from the same admin applies or cancels it. The service decides who
// is an admin, from the sender id the gateway saw. Anything it does not claim (matched: false), a
// channel message, or a service failure falls through to the agent as usual.
import {
  looksLikeFieldUpdate,
  slackConfirmWord,
} from "../../workflows/field-updates/slack-text.js";
import type { SlackStopDispatchContext, SlackStopDispatchEvent } from "./slack-stop-hook.js";

export type ApplySlackFieldUpdate = (params: {
  slackUserId: string;
  text: string;
}) => Promise<unknown>;

export async function handleSlackFieldUpdateDispatch(
  event: SlackStopDispatchEvent,
  ctx: SlackStopDispatchContext,
  apply: ApplySlackFieldUpdate,
): Promise<{ handled: true; text: string } | undefined> {
  if (event.isGroup !== false || (event.channel ?? ctx.channelId) !== "slack") {
    return undefined;
  }
  const text = (event.content || event.body || "").trim();
  const slackUserId = (event.senderId ?? ctx.senderId ?? "").trim();
  if (!text || !slackUserId || (!slackConfirmWord(text) && !looksLikeFieldUpdate(text))) {
    return undefined;
  }
  try {
    const result = (await apply({ slackUserId, text })) as { matched?: boolean; reply?: string };
    return result?.matched && result.reply ? { handled: true, text: result.reply } : undefined;
  } catch {
    return undefined;
  }
}
