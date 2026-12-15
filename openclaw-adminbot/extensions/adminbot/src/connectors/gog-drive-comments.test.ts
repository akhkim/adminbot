import { describe, expect, it, vi } from "vitest";
import { createGogDriveComments, parseDriveComments } from "./gog-drive-comments.js";

const FILE = "sheet_file_id_0123456789";

function flag(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

describe("parseDriveComments", () => {
  it("keeps open comments and drops resolved and deleted ones", () => {
    const output = JSON.stringify({
      comments: [
        {
          id: "c1",
          content: "onboard him",
          anchor: '{"r":4}',
          createdTime: "2026-12-14T10:00:00Z",
          author: { displayName: "Prof Example", emailAddress: "prof@example.org" },
          quotedFileContent: { value: "Ada Example" },
          replies: [{ id: "r1" }],
        },
        { id: "c2", content: "done", resolved: true },
        { id: "c3", content: "gone", deleted: true },
      ],
    });
    expect(parseDriveComments(output)).toEqual([
      {
        id: "c1",
        content: "onboard him",
        author: "Prof Example",
        author_email: "prof@example.org",
        created_at: "2026-12-14T10:00:00Z",
        resolved: false,
        anchor: '{"r":4}',
        quoted: "Ada Example",
        reply_count: 1,
      },
    ]);
  });

  it("throws on output that is not a comment list, rather than reading it as none", () => {
    expect(() => parseDriveComments("not json")).toThrow(/JSON/u);
    expect(() => parseDriveComments("{}")).toThrow(/no comments list/u);
  });
});

describe("createGogDriveComments", () => {
  it("lists through one pinned, read-only Drive method", async () => {
    const capture = vi.fn(async (_args: string[]) => JSON.stringify({ comments: [] }));
    const client = createGogDriveComments({ env: {}, capture });
    expect(await client.listOpen(FILE)).toEqual([]);
    const args = capture.mock.calls[0]![0];
    expect(args.slice(0, 4)).toEqual([
      "--json",
      "--no-input",
      "--enable-commands-exact",
      "api.call,api.drive.comments.list",
    ]);
    expect(args).toContain("--readonly");
    expect(args).not.toContain("--allow-write");
    expect(JSON.parse(flag(args, "--params")!)).toMatchObject({ fileId: FILE });
  });

  it("replies with writes opted in, and resolves only when asked", async () => {
    const capture = vi.fn(async (_args: string[]) => JSON.stringify({ id: "reply-1" }));
    const client = createGogDriveComments({ env: { GOG_ACCOUNT: "bot@example.org" }, capture });

    expect(await client.reply(FILE, "c1", "done: Ada onboarded", true)).toEqual({
      reply_id: "reply-1",
    });
    const args = capture.mock.calls[0]![0];
    expect(args[3]).toBe("api.call,api.drive.replies.create");
    expect(args).toEqual(expect.arrayContaining(["--account", "bot@example.org", "--force", "--allow-write"]));
    expect(JSON.parse(flag(args, "--params")!)).toEqual({ fileId: FILE, commentId: "c1", fields: "id" });
    expect(JSON.parse(flag(args, "--body")!)).toEqual({
      content: "done: Ada onboarded",
      action: "resolve",
    });

    await client.reply(FILE, "c1", "failed: no row", false);
    expect(JSON.parse(flag(capture.mock.calls[1]![0], "--body")!)).toEqual({
      content: "failed: no row",
    });
  });

  it("refuses bad ids and empty text before calling gog", async () => {
    const capture = vi.fn(async () => "{}");
    const client = createGogDriveComments({ env: {}, capture });
    await expect(client.listOpen("../etc")).rejects.toThrow();
    await expect(client.reply(FILE, "c 1", "x", false)).rejects.toThrow();
    await expect(client.reply(FILE, "c1", "  ", false)).rejects.toThrow();
    expect(capture).not.toHaveBeenCalled();
  });
});
