import { describe, expect, it, vi } from "vitest";
import { oneOnOneFolderReader, renameDriveFolder } from "./drive-folder.js";
import { createGogAdminBotExecutor } from "./gog.js";

const FOLDER = "1FoLdErAbCdEfGhIjKlMnOp";

function fakeDrive(initial: string, options: { keep?: boolean } = {}) {
  let name = initial;
  const capture = vi.fn(async (_args: string[]) => JSON.stringify({ id: FOLDER, name }));
  const run = vi.fn(async (args: string[]) => {
    if (options.keep !== false) {
      name = JSON.parse(args[args.indexOf("--body") + 1] ?? "{}").name;
    }
  });
  return { capture, run };
}

describe("renameDriveFolder", () => {
  it("renames through files.update with a write-scoped call and reads the name back", async () => {
    const { capture, run } = fakeDrive("notes");
    await renameDriveFolder(
      { file_id: FOLDER, name: "Pat-AndrewKim", previous_name: "notes" },
      capture,
      run,
    );
    expect(run).toHaveBeenCalledTimes(1);
    const args = run.mock.calls[0]?.[0] ?? [];
    expect(args).toContain("api.call,api.drive.files.update");
    expect(args).toContain("--allow-write");
    expect(args).toContain("--force");
    expect(JSON.parse(args[args.indexOf("--params") + 1] ?? "{}")).toMatchObject({
      fileId: FOLDER,
    });
    expect(capture.mock.calls.every(([read]) => read.includes("--readonly"))).toBe(true);
    expect(capture).toHaveBeenCalledTimes(2);
  });

  it("does nothing when the folder already has the name", async () => {
    const { capture, run } = fakeDrive("Pat-AndrewKim");
    await renameDriveFolder({ file_id: FOLDER, name: "Pat-AndrewKim" }, capture, run);
    expect(run).not.toHaveBeenCalled();
  });

  it("refuses when the member renamed the folder after the check", async () => {
    const { capture, run } = fakeDrive("something else");
    await expect(
      renameDriveFolder(
        { file_id: FOLDER, name: "Pat-AndrewKim", previous_name: "notes" },
        capture,
        run,
      ),
    ).rejects.toThrow("renamed since the check");
    expect(run).not.toHaveBeenCalled();
  });

  it("fails when Drive does not keep the name", async () => {
    const { capture, run } = fakeDrive("notes", { keep: false });
    await expect(
      renameDriveFolder({ file_id: FOLDER, name: "Pat-AndrewKim" }, capture, run),
    ).rejects.toThrow("did not keep");
  });

  it("validates the payload before any call", async () => {
    const { capture, run } = fakeDrive("notes");
    for (const payload of [
      { file_id: "../etc", name: "Pat-AndrewKim" },
      { file_id: FOLDER, name: "" },
      { file_id: FOLDER, name: "a/b" },
    ]) {
      await expect(renameDriveFolder(payload, capture, run)).rejects.toThrow();
    }
    expect(capture).not.toHaveBeenCalled();
  });

  it("is what the gog executor runs for drive.rename_folder", async () => {
    const { capture, run } = fakeDrive("notes");
    const executor = createGogAdminBotExecutor({ capture, run });
    const outcome = await executor.execute({
      type: "drive.rename_folder",
      proposed_payload: { file_id: FOLDER, name: "Pat-AndrewKim" },
    } as never);
    expect(outcome).toMatchObject({ handled: true });
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe("oneOnOneFolderReader", () => {
  it("carries the account it reads as, for the member nudge to name", () => {
    const missing = async () => ({ status: "missing" }) as const;
    const never = async () => [];
    expect(oneOnOneFolderReader(missing, never, "adminbot@example.test").account).toBe(
      "adminbot@example.test",
    );
    expect(oneOnOneFolderReader(missing, never).account).toBeUndefined();
  });

  const permissions = [{ type: "user", role: "writer", emailAddress: "pi@example.test" }];

  it("returns the name, whether the bot can rename, and the sharing", async () => {
    const read = oneOnOneFolderReader(
      async () => ({ status: "found", name: "Pat-AndrewKim", canEdit: false }),
      async () => permissions,
    );
    expect(await read(FOLDER)).toEqual({
      status: "found",
      name: "Pat-AndrewKim",
      canRename: false,
      permissions,
    });
  });

  it("reports a sharing list Drive refused instead of throwing", async () => {
    const read = oneOnOneFolderReader(
      async () => ({ status: "found", name: "x" }),
      async () => {
        throw new Error("403 insufficientFilePermissions");
      },
    );
    expect(await read(FOLDER)).toMatchObject({
      status: "found",
      permissionsError: "403 insufficientFilePermissions",
    });
  });

  it("passes on missing and unreadable, and treats a trashed folder as unreadable", async () => {
    const never = async () => permissions;
    expect(await oneOnOneFolderReader(async () => ({ status: "missing" }), never)(FOLDER)).toEqual({
      status: "missing",
    });
    expect(
      await oneOnOneFolderReader(
        async () => ({ status: "found", name: "x", trashed: true }),
        never,
      )(FOLDER),
    ).toMatchObject({ status: "unreadable" });
  });
});
