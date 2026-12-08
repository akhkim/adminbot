import { describe, expect, it, vi } from "vitest";
import { handleSlackFieldUpdateDispatch } from "./slack-field-update-hook.js";

const dm = (content: string) => ({ content, channel: "slack", senderId: "UADMIN", isGroup: false });

describe("handleSlackFieldUpdateDispatch", () => {
  it("passes an update and its confirmation to the service and returns its reply", async () => {
    const apply = vi.fn(async () => ({ matched: true, reply: "Change for Ada…" }));
    expect(await handleSlackFieldUpdateDispatch(dm("Ada is now on leave"), {}, apply)).toEqual({
      handled: true,
      text: "Change for Ada…",
    });
    expect(apply).toHaveBeenCalledWith({ slackUserId: "UADMIN", text: "Ada is now on leave" });
    await handleSlackFieldUpdateDispatch(dm("Yes."), {}, apply);
    expect(apply).toHaveBeenLastCalledWith({ slackUserId: "UADMIN", text: "Yes." });
  });

  it("leaves questions, channels and unclaimed messages to the agent", async () => {
    const apply = vi.fn(async () => ({ matched: false }));
    expect(
      await handleSlackFieldUpdateDispatch(dm("what time is lab meeting?"), {}, apply),
    ).toBeUndefined();
    expect(apply).not.toHaveBeenCalled();
    expect(
      await handleSlackFieldUpdateDispatch(
        { ...dm("Ada is now on leave"), isGroup: true },
        {},
        apply,
      ),
    ).toBeUndefined();
    expect(apply).not.toHaveBeenCalled();
    expect(
      await handleSlackFieldUpdateDispatch(dm("Ada is now on leave"), {}, apply),
    ).toBeUndefined();
  });

  it("falls through when the service fails", async () => {
    const apply = vi.fn(async () => {
      throw new Error("down");
    });
    expect(await handleSlackFieldUpdateDispatch(dm("yes"), {}, apply)).toBeUndefined();
  });
});
