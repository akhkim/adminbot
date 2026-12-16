import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdminBotStoredProposal } from "../contracts/actions.js";
import type {
  OneOnOneFolderRead,
  OneOnOneFolderReader,
} from "../workflows/members/one-on-one-folder.js";
import { AdminBotMemoryStore, AdminBotService } from "./service.js";
import { runOneOnOneFolderCheck } from "./service.one-on-one-folders.js";

// Synthetic identities only.
const PI_EMAIL = "pi@example.test";
const FOLDER = "1FoLdErAbCdEfGhIjKlMnOp";
const FOLDER_URL = `https://drive.google.com/drive/folders/${FOLDER}`;
const BOT_EMAIL = "adminbot@example.test";

function unwrap<T>(
  result: { ok: true; payload: T } | { ok: false; error: { message: string } },
): T {
  if (!result.ok) {
    throw new Error(result.error.message);
  }
  return result.payload;
}

function setup(
  options: {
    enabled?: boolean;
    read?: OneOnOneFolderRead;
    renameFails?: string;
    member?: Record<string, unknown>;
  } = {},
) {
  const executed: AdminBotStoredProposal[] = [];
  const execute = vi.fn(async (proposal: AdminBotStoredProposal) => {
    if (proposal.type === "drive.rename_folder" && options.renameFails) {
      throw new Error(options.renameFails);
    }
    executed.push(proposal);
    return { handled: true };
  });
  let read: OneOnOneFolderRead = options.read ?? {
    status: "found",
    name: "Pat-AndrewKim",
    permissions: [{ type: "user", role: "writer", emailAddress: PI_EMAIL }],
  };
  const reads: string[] = [];
  const reader: OneOnOneFolderReader = async (id) => {
    reads.push(id);
    return read;
  };
  reader.account = BOT_EMAIL;
  const store = new AdminBotMemoryStore();
  const service = new AdminBotService(store, {
    executor: { execute },
    oneOnOneFolderReader: reader,
    oneOnOneFolderCheckDelayMs: 1_000,
  });
  unwrap(
    service.upsertLabMember({
      id: "pi",
      name: "Pat Example",
      email: PI_EMAIL,
      privilege_level: "admin",
    }),
  );
  unwrap(
    service.upsertLabMember({
      id: "andrew",
      name: "Andrew Kim",
      email: "andrew@example.test",
      slack_user_id: "UANDREW",
      privilege_level: "member",
      receives_nudges: true,
      one_on_one_folder_url: FOLDER_URL,
      ...options.member,
    }),
  );
  unwrap(
    service.updateSettings({
      head_professor_member_id: "pi",
      one_on_one_folder_check_enabled: options.enabled ?? true,
    }),
  );
  const run = (day: string, live = true) =>
    runOneOnOneFolderCheck(service, store, {
      actor: "system:test",
      live,
      reader,
      now: new Date(`${day}T12:00:00Z`),
    });
  const nudges = () =>
    executed
      .filter((proposal) => proposal.type === "member_nudge.send")
      .map((proposal) => proposal.proposed_payload as Record<string, unknown>);
  return {
    service,
    store,
    run,
    executed,
    nudges,
    reads,
    setRead: (next: OneOnOneFolderRead) => {
      read = next;
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("runOneOnOneFolderCheck", () => {
  it("leaves a well-named folder the head professor can edit alone", async () => {
    const { run, executed, reads } = setup();
    const result = await run("2026-12-07");
    expect(reads).toEqual([FOLDER]);
    expect(result.rows).toEqual([
      expect.objectContaining({
        member_id: "andrew",
        name_ok: true,
        edit_access_ok: true,
        actions: ["none"],
      }),
    ]);
    expect(executed).toEqual([]);
  });

  it("changes nothing in a preview, and stays a preview while the setting is off", async () => {
    for (const [enabled, live] of [
      [true, false],
      [false, true],
    ] as const) {
      const { run, executed, store } = setup({
        enabled,
        read: { status: "found", name: "notes", permissions: [] },
      });
      const result = await run("2026-12-07", live);
      expect(result.live).toBe(false);
      expect(result.rows[0]?.actions).toEqual(["rename", "nudge_slack"]);
      expect(executed).toEqual([]);
      expect(store.listProposalsByType("drive.rename_folder")).toEqual([]);
      expect(store.listNudgeLedger("one_on_one_folder")).toEqual([]);
    }
  });

  it("renames a misnamed folder under the standing policy, without nudging", async () => {
    const { run, executed, store, service } = setup({
      read: {
        status: "found",
        name: "andrew 1:1",
        permissions: [{ type: "user", role: "writer", emailAddress: PI_EMAIL }],
      },
    });
    const result = await run("2026-12-07");
    expect(result.rows[0]).toMatchObject({ actions: ["rename"], renamed: true });
    expect(executed.map((proposal) => proposal.type)).toEqual(["drive.rename_folder"]);
    expect(executed[0]?.proposed_payload).toEqual({
      file_id: FOLDER,
      name: "Pat-AndrewKim",
      previous_name: "andrew 1:1",
    });
    const [proposal] = store.listProposalsByType("drive.rename_folder");
    expect(proposal?.status).toBe("executed");
    expect(proposal?.idempotency_key).toBe(`one-on-one-folder:rename:${FOLDER}:andrew 1:1`);
    expect(JSON.stringify(proposal?.approvals)).toContain("system:one-on-one-folder-policy");
    const audit = service
      .listAuditEvents()
      .find((event) => event.type === "members.one_on_one_folder_checked");
    expect(audit?.details).toMatchObject({ member_id: "andrew", renamed: true });
    // The confidential link stays out of the audit log.
    expect(JSON.stringify(audit)).not.toContain("drive.google.com");
    // A second run does not propose the same rename again.
    await run("2026-12-08");
    expect(store.listProposalsByType("drive.rename_folder")).toHaveLength(1);
  });

  it("falls through to the nudge when the rename fails for lack of edit rights", async () => {
    const { run, nudges } = setup({
      renameFails: "403 insufficientFilePermissions",
      read: {
        status: "found",
        name: "notes",
        permissions: [{ type: "user", role: "writer", emailAddress: PI_EMAIL }],
      },
    });
    const result = await run("2026-12-07");
    expect(result.rows[0]).toMatchObject({
      actions: ["rename", "nudge_slack"],
      renamed: false,
      nudged: "slack",
    });
    expect(result.failed[0]?.reason).toContain("rename failed");
    expect(nudges()).toHaveLength(1);
    expect(String(nudges()[0]?.message)).toContain(
      'click "Rename", and change it to exactly: Pat-AndrewKim',
    );
  });

  it("skips the rename and asks the member when Drive says the bot cannot edit", async () => {
    const { run, executed } = setup({
      read: {
        status: "found",
        name: "notes",
        canRename: false,
        permissions: [{ type: "user", role: "writer", emailAddress: PI_EMAIL }],
      },
    });
    const result = await run("2026-12-07");
    expect(result.rows[0]?.actions).toEqual(["nudge_slack"]);
    expect(executed.map((proposal) => proposal.type)).toEqual(["member_nudge.send"]);
  });

  it("nudges on Slack first, then by email after the cooldown, then waits", async () => {
    const { run, nudges, store } = setup({
      read: {
        status: "found",
        name: "Pat-AndrewKim",
        permissions: [{ type: "user", role: "commenter", emailAddress: PI_EMAIL }],
      },
    });
    expect((await run("2026-12-07")).rows[0]).toMatchObject({ nudged: "slack" });
    expect((await run("2026-12-08")).rows[0]?.actions).toEqual(["nudge_not_due"]);
    expect((await run("2026-12-10")).rows[0]).toMatchObject({ nudged: "email" });
    expect((await run("2026-12-11")).rows[0]?.actions).toEqual(["nudge_not_due"]);
    expect(nudges().map((payload) => payload.channel)).toEqual(["slack", "email"]);
    expect(store.listNudgeLedger("one_on_one_folder")).toEqual([
      expect.objectContaining({ member_id: "andrew", subject_id: FOLDER, nudge_count: 2 }),
    ]);
  });

  it("starts the ladder over once the folder is fixed", async () => {
    const { run, setRead, store } = setup({
      read: { status: "found", name: "Pat-AndrewKim", permissions: [] },
    });
    await run("2026-12-07");
    setRead({
      status: "found",
      name: "Pat-AndrewKim",
      permissions: [{ type: "user", role: "writer", emailAddress: PI_EMAIL }],
    });
    await run("2026-12-08");
    expect(store.listNudgeLedger("one_on_one_folder")[0]?.nudge_count).toBe(0);
  });

  it("nudges about a folder AdminBot cannot read, and never passes it", async () => {
    for (const read of [
      { status: "missing" } as const,
      { status: "unreadable", reason: "gog failed" } as const,
      { status: "found", name: "Pat-AndrewKim", permissionsError: "403" } as const,
    ]) {
      const { run, executed, nudges } = setup({ read });
      const result = await run("2026-12-07");
      expect(result.rows[0]).toMatchObject({ edit_access_ok: false, nudged: "slack" });
      expect(executed.some((proposal) => proposal.type === "drive.rename_folder")).toBe(false);
      // The fix is AdminBot's access: asking only for the professor's would not clear the warning.
      expect(String(nudges()[0]?.message)).toContain(`Type ${BOT_EMAIL}, set the role`);
    }
  });

  it("nudges about a link that is not a Drive folder without reading Drive", async () => {
    const { run, reads, store } = setup({ member: {} });
    // Written straight to the store: the profile form refuses this shape, an old import may not.
    const andrew = store.getLabMember("andrew");
    store.saveLabMember({ ...andrew!, one_on_one_folder_url: "https://example.test/folder" });
    const result = await run("2026-12-07");
    expect(reads).toEqual([]);
    expect(result.rows[0]).toMatchObject({ edit_access_ok: false, nudged: "slack" });
    expect(store.listNudgeLedger("one_on_one_folder")[0]?.subject_id).toBe("member:andrew");
  });

  it("skips the head professor and members with no link", async () => {
    const { run, service } = setup();
    unwrap(
      service.upsertLabMember({ id: "blank", name: "Blank Member", privilege_level: "member" }),
    );
    const result = await run("2026-12-07");
    expect(result.rows.map((row) => row.member_id)).toEqual(["andrew"]);
    expect(result.skipped).toEqual([
      { member_id: "blank", reason: "no 1:1 folder link on the profile" },
    ]);
  });

  it("refuses to run without a head professor", async () => {
    const { run, service } = setup();
    unwrap(service.updateSettings({ head_professor_member_id: "" }));
    const result = await run("2026-12-07");
    expect(result.error).toContain("head professor");
    expect(result.rows).toEqual([]);
  });
});

describe("the profile-save trigger", () => {
  it("checks a member soon after they save a new folder link", async () => {
    vi.useFakeTimers();
    const { service, reads } = setup({ member: { one_on_one_folder_url: undefined } });
    unwrap(service.updateOwnProfile("andrew", { one_on_one_folder_url: FOLDER_URL }));
    expect(reads).toEqual([]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(reads).toEqual([FOLDER]);
  });

  it("does nothing on save while the setting is off", async () => {
    vi.useFakeTimers();
    const { service, reads } = setup({
      enabled: false,
      member: { one_on_one_folder_url: undefined },
    });
    unwrap(service.updateOwnProfile("andrew", { one_on_one_folder_url: FOLDER_URL }));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(reads).toEqual([]);
  });
});

describe("POST-less service wrapper", () => {
  it("answers 503 when no Drive reader is configured", async () => {
    const service = new AdminBotService();
    const result = await service.checkOneOnOneFolders({ actor: "a", live: false });
    expect(result).toMatchObject({ ok: false, status: 503 });
  });
});
