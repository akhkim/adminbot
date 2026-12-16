// Reads and renames a member's 1:1 Drive folder through gog.
//
// The rename touches nothing but the folder's `name`: no move, no sharing change. Both calls are
// pinned to one discovery method each, so the policy gog enforces is exactly what this file does.
import type { AdminBotDriveProbe } from "../contracts/drive-links.js";
import type {
  OneOnOneFolderPermission,
  OneOnOneFolderReader,
} from "../workflows/members/one-on-one-folder.js";

type Capture = (args: string[]) => Promise<string>;

const DRIVE_FILE_ID = /^[A-Za-z0-9_-]{10,200}$/u;
// Drive allows far longer names, but a folder name built from two name parts never gets close, so
// anything longer is a payload nobody meant to approve.
const MAX_NAME_LENGTH = 200;

function driveFilesArgs(method: "get" | "update", params: Record<string, unknown>): string[] {
  return [
    "--json",
    "--no-input",
    "--enable-commands-exact",
    // gog refuses a discovery method unless the policy names it as well as `api.call`.
    `api.call,api.drive.files.${method}`,
    // Where readGogDrivePermissions puts it: a read cannot become a write whatever follows.
    ...(method === "get" ? ["--readonly"] : []),
    "api",
    "call",
    "drive",
    "v3",
    `drive.files.${method}`,
    "--params",
    JSON.stringify(params),
    "--scope",
    "https://www.googleapis.com/auth/drive",
  ];
}

function readName(output: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(output.trim());
  } catch {
    throw new Error("Drive returned no JSON for the folder");
  }
  const record = (parsed && typeof parsed === "object" ? parsed : {}) as Record<string, unknown>;
  const file = (record.result ?? record.file ?? record) as Record<string, unknown>;
  if (typeof file.name !== "string") {
    throw new Error("Drive returned the folder without a name");
  }
  return file.name;
}

/** The `drive.rename_folder` action: validates the approved payload, renames, reads it back. */
// A folder name comes from a member's profile; control characters and slashes have no place in it.
function hasUnsafeNameCharacter(name: string): boolean {
  for (let index = 0; index < name.length; index += 1) {
    const code = name.charCodeAt(index);
    if (code < 0x20 || code === 0x7f || code === 0x2f) {
      return true;
    }
  }
  return false;
}

export async function renameDriveFolder(
  payload: Record<string, unknown>,
  capture: Capture,
  run: (args: string[]) => Promise<unknown>,
): Promise<void> {
  const fileId = typeof payload.file_id === "string" ? payload.file_id.trim() : "";
  if (!DRIVE_FILE_ID.test(fileId)) {
    throw new Error("drive.rename_folder requires a Drive file id");
  }
  const name = typeof payload.name === "string" ? payload.name.trim() : "";
  if (!name || name.length > MAX_NAME_LENGTH || hasUnsafeNameCharacter(name)) {
    throw new Error("drive.rename_folder requires a plain folder name");
  }
  const read = async () =>
    readName(
      await capture(driveFilesArgs("get", { fileId, supportsAllDrives: true, fields: "id,name" })),
    );
  const before = await read();
  if (before === name) {
    return;
  }
  // The approval named the old name too. A folder the member renamed in the meantime is theirs to
  // name; the next check sees the new name and decides again.
  const previous = typeof payload.previous_name === "string" ? payload.previous_name : undefined;
  if (previous !== undefined && before !== previous) {
    throw new Error("The folder was renamed since the check; the next check decides again");
  }
  await run([
    ...driveFilesArgs("update", { fileId, supportsAllDrives: true, fields: "id,name" }),
    "--allow-write",
    // gog refuses a write through a discovery method without --force when it runs non-interactively.
    "--force",
    "--body",
    JSON.stringify({ name }),
  ]);
  if ((await read()) !== name) {
    throw new Error("Drive did not keep the new folder name");
  }
}

/**
 * The 1:1 folder reader: the Drive probe for the name and whether this account can edit, then the
 * folder's sharing. A sharing list Drive refuses is reported, not thrown, because Drive lets only
 * people who can share a file list its grants, and that is a normal answer for a member's folder.
 */
export function oneOnOneFolderReader(
  probe: AdminBotDriveProbe,
  readPermissions: (fileId: string) => Promise<OneOnOneFolderPermission[]>,
  account?: string,
): OneOnOneFolderReader {
  const reader: OneOnOneFolderReader = async (folderId) => {
    const found = await probe(folderId);
    if (found.status === "missing") {
      return { status: "missing" };
    }
    if (found.status !== "found") {
      return { status: "unreadable", reason: found.reason };
    }
    if (found.trashed) {
      return { status: "unreadable", reason: "the folder is in the trash" };
    }
    if (found.name === undefined) {
      return { status: "unreadable", reason: "Drive returned no folder name" };
    }
    const base = {
      status: "found" as const,
      name: found.name,
      ...(typeof found.canEdit === "boolean" ? { canRename: found.canEdit } : {}),
    };
    try {
      return { ...base, permissions: await readPermissions(folderId) };
    } catch (error) {
      return {
        ...base,
        permissionsError: (error instanceof Error ? error.message : String(error)).slice(0, 200),
      };
    }
  };
  if (account) {
    reader.account = account;
  }
  return reader;
}
