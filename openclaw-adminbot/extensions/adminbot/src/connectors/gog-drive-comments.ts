// Comments on a Drive file (the RA List spreadsheet), read and answered over the gog CLI.
//
// Through `gog api call` like the Sheets and Slides connectors, each call pinned with
// --enable-commands-exact to the one Drive method it makes, so the JSON is the Drive API's own
// documented shape rather than whatever a gog subcommand prints this release.

import { createGogCaptureWith, readGogSheetRows } from "./gog.js";

type GogCapture = (args: string[]) => Promise<string>;

const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive";
const FILE_ID = /^[A-Za-z0-9_-]{10,200}$/u;

export type DriveComment = {
  id: string;
  content: string;
  author: string;
  author_email?: string;
  created_at: string;
  resolved: boolean;
  /** Drive's opaque anchor; for a Sheets cell comment it names the cell. */
  anchor?: string;
  /** The cell text the comment was left on, when Drive reports it. */
  quoted?: string;
  reply_count: number;
};

export type DriveCommentsClient = {
  listOpen(fileId: string): Promise<DriveComment[]>;
  /** Posts `content` under the comment; `resolve` also marks the thread resolved. */
  reply(
    fileId: string,
    commentId: string,
    content: string,
    resolve: boolean,
  ): Promise<{ reply_id: string }>;
};

function rootArgs(method: string, env: NodeJS.ProcessEnv | undefined, write: boolean): string[] {
  const args = [
    "--json",
    "--no-input",
    "--enable-commands-exact",
    `api.call,api.${method.toLowerCase()}`,
  ];
  const account = (env ?? process.env).GOG_ACCOUNT?.trim();
  if (account) args.push("--account", account);
  if (write) args.push("--force");
  return args;
}

function requireFileId(fileId: string): string {
  const id = fileId.trim();
  if (!FILE_ID.test(id)) throw new Error("a Drive file id is required");
  return id;
}

/** Drive's comments.list answer, open threads only. Throws on anything that is not that shape. */
export function parseDriveComments(output: string): DriveComment[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(output.trim());
  } catch {
    throw new Error("gog drive comments did not return JSON output");
  }
  const list = (parsed as { comments?: unknown } | null)?.comments;
  if (!Array.isArray(list)) {
    throw new Error("gog drive comments returned no comments list");
  }
  const comments: DriveComment[] = [];
  for (const entry of list) {
    const record = (entry ?? {}) as Record<string, unknown>;
    if (typeof record.id !== "string" || record.deleted === true) continue;
    const author = (record.author ?? {}) as Record<string, unknown>;
    const quoted = (record.quotedFileContent ?? {}) as Record<string, unknown>;
    const comment: DriveComment = {
      id: record.id,
      content: typeof record.content === "string" ? record.content : "",
      author: typeof author.displayName === "string" ? author.displayName : "",
      created_at: typeof record.createdTime === "string" ? record.createdTime : "",
      resolved: record.resolved === true,
      reply_count: Array.isArray(record.replies) ? record.replies.length : 0,
      ...(typeof author.emailAddress === "string" ? { author_email: author.emailAddress } : {}),
      ...(typeof record.anchor === "string" ? { anchor: record.anchor } : {}),
      ...(typeof quoted.value === "string" && quoted.value ? { quoted: quoted.value } : {}),
    };
    if (!comment.resolved) comments.push(comment);
  }
  return comments;
}

export function createGogDriveComments(
  options: { env?: NodeJS.ProcessEnv; capture?: GogCapture } = {},
): DriveCommentsClient {
  const capture = options.capture ?? createGogCaptureWith({ env: options.env });
  return {
    async listOpen(fileId) {
      const args = rootArgs("drive.comments.list", options.env, false);
      args.push(
        "--readonly",
        "api",
        "call",
        "drive",
        "v3",
        "drive.comments.list",
        "--params",
        JSON.stringify({
          fileId: requireFileId(fileId),
          includeDeleted: false,
          pageSize: 100,
          fields:
            "comments(id,content,anchor,resolved,deleted,createdTime,author(displayName,emailAddress),quotedFileContent(value),replies(id))",
        }),
        "--scope",
        DRIVE_SCOPE,
      );
      return parseDriveComments(await capture(args));
    },
    async reply(fileId, commentId, content, resolve) {
      if (!/^[A-Za-z0-9_-]{1,200}$/u.test(commentId)) {
        throw new Error("a Drive comment id is required");
      }
      const text = content.trim();
      if (!text) throw new Error("a reply needs text");
      const args = rootArgs("drive.replies.create", options.env, true);
      args.push(
        "api",
        "call",
        "drive",
        "v3",
        "drive.replies.create",
        "--params",
        JSON.stringify({ fileId: requireFileId(fileId), commentId, fields: "id" }),
        "--body",
        JSON.stringify(resolve ? { content: text, action: "resolve" } : { content: text }),
        "--allow-write",
        "--scope",
        DRIVE_SCOPE,
      );
      const output = await capture(args);
      let id = "";
      try {
        id = String((JSON.parse(output.trim()) as { id?: unknown } | null)?.id ?? "");
      } catch {
        // The reply may have posted; the caller records the output as unknown rather than failed.
      }
      return { reply_id: id };
    },
  };
}

/** What the RA List routes need from Google: the response rows and the comment thread. */
export type RaListGoogle = {
  /** The tab's cells as strings, header first. `range` is A1, with the tab title when given. */
  readRows(sheetId: string, range?: string): Promise<string[][]>;
  comments: DriveCommentsClient;
};

export function createGogRaListGoogle(env?: NodeJS.ProcessEnv): RaListGoogle {
  return {
    readRows: (sheetId, range) => readGogSheetRows(sheetId, { env, ...(range ? { range } : {}) }),
    comments: createGogDriveComments({ env }),
  };
}
