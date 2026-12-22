import { describe, expect, it, vi } from "vitest";
import type { SlackDirectoryUser } from "../workflows/members/slack-roster-sync.js";
import { AdminBotMemoryStore, AdminBotService } from "./service.js";

// Synthetic people only; the Slack read is a stub, so nothing reaches Slack.
const ACTOR = "system:external-slack-photos";
const photo = (id: string) => `https://avatars.test/${id}.png`;

function slack(id: string, extra: Partial<SlackDirectoryUser> = {}): SlackDirectoryUser {
  return {
    id,
    deleted: false,
    is_bot: false,
    is_app_user: false,
    is_restricted: false,
    is_ultra_restricted: false,
    real_name: `Person ${id}`,
    image: photo(id),
    ...extra,
  };
}

function lab(users: SlackDirectoryUser[]) {
  const store = new AdminBotMemoryStore();
  const execute = vi.fn(async () => ({ handled: true }));
  const service = new AdminBotService(store, { executor: { execute } });
  const seed = (id: string, extra: Record<string, unknown> = {}, source?: "member") => {
    const saved = service.upsertLabMember(
      { id, name: `Synthetic ${id}`, privilege_level: "external_collaborator", ...extra },
      source ? { source, actor: id } : undefined,
    );
    if (!saved.ok) {
      throw new Error(saved.error.message);
    }
  };
  const read = vi.fn(async (_linkedIds: readonly string[]) => ({
    users,
    failed_channels: [],
    failed_users: [],
  }));
  const run = async (dryRun = false) => {
    const result = await service.syncExternalSlackPhotos(read, { actor: ACTOR, dryRun });
    if (!result.ok) {
      throw new Error(result.error.message);
    }
    return result.payload;
  };
  return { store, seed, read, run, execute };
}

describe("external Slack photo sync", () => {
  it("fills photos by Slack ID and by email, changes nothing else, and is idempotent", async () => {
    const { store, seed, read, run, execute } = lab([
      slack("ULINKED"),
      slack("UMAIL", { email: "By-Mail@partner.test" }),
      slack("USTRANGER"),
    ]);
    seed("linked", { slack_user_id: "ULINKED", avatar_url: photo("old") });
    seed("by-mail", { email: "by-mail@partner.test" });
    const report = await run();
    expect(read).toHaveBeenCalledWith(["ULINKED"]);
    expect(report).toMatchObject({ updated: 2, unmatched: 1, failed: [] });
    expect(store.getLabMember("linked")?.avatar_url).toBe(photo("ULINKED"));
    const byMail = store.getLabMember("by-mail");
    expect(byMail?.avatar_url).toBe(photo("UMAIL"));
    expect(byMail?.slack_user_id).toBeUndefined();
    expect(byMail?.name).toBe("Synthetic by-mail");
    expect(byMail?.privilege_level).toBe("external_collaborator");
    expect(byMail?.field_provenance?.avatar_url?.source).toBe("import");
    expect(store.listLabMembers()).toHaveLength(2);
    expect(execute).not.toHaveBeenCalled();
    expect(await run()).toMatchObject({ updated: 0, unchanged: 2 });
  });

  it("keeps a member's own photo, and the stored one when Slack has none", async () => {
    const { store, seed, run } = lab([slack("UOWN"), slack("UNONE", { image: undefined })]);
    seed("own", { slack_user_id: "UOWN" });
    seed("own", { avatar_url: photo("chosen") }, "member");
    seed("none", { slack_user_id: "UNONE", avatar_url: photo("stored") });
    expect(await run()).toMatchObject({ updated: 0, kept_own_photo: 1, no_photo: 1 });
    expect(store.getLabMember("own")?.avatar_url).toBe(photo("chosen"));
    expect(store.getLabMember("none")?.avatar_url).toBe(photo("stored"));
  });

  it("skips opt-outs, bots and deactivated accounts, and never guesses at a shared email", async () => {
    const { store, seed, run } = lab([
      slack("UDNC"),
      slack("UBOT", { is_bot: true }),
      slack("ULEFT", { deleted: true }),
      slack("UTWO", { email: "shared@partner.test" }),
      slack("USECOND", { email: "taken@partner.test" }),
    ]);
    seed("dnc", { name: "Null,do not contact", slack_user_id: "UDNC" });
    seed("bot", { slack_user_id: "UBOT" });
    seed("left", { slack_user_id: "ULEFT" });
    seed("one", { email: "shared@partner.test" });
    seed("two", { email: "shared@partner.test" });
    // Linked to another account already, so the email alone proves nothing.
    seed("taken", { email: "taken@partner.test", slack_user_id: "UFIRST" });
    expect(await run()).toMatchObject({
      updated: 0,
      skipped: 3,
      unmatched: 1,
      ambiguous: [{ slack_user_id: "UTWO", member_ids: ["one", "two"] }],
    });
    expect(store.listLabMembers().some((member) => member.avatar_url)).toBe(false);
  });

  it("writes nothing on a dry run", async () => {
    const { store, seed, run } = lab([slack("ULINKED")]);
    seed("linked", { slack_user_id: "ULINKED" });
    const report = await run(true);
    expect(report).toMatchObject({ dry_run: true, updated: 0 });
    expect(report.updates).toHaveLength(1);
    expect(store.getLabMember("linked")?.avatar_url).toBeUndefined();
  });
});
