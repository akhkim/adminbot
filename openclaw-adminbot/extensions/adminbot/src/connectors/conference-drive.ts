import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { AnnouncementPlan } from "../api/announcement-doc.js";

const folder = "application/vnd.google-apps.folder";
const doc = "application/vnd.google-apps.document";
const drive = "https://www.googleapis.com/drive/v3/files";
const docs = "https://docs.googleapis.com/v1/documents/";
const fields = "id,name,mimeType,parents,trashed,appProperties,permissions(type,role,emailAddress)";
type FileInfo = {
  id: string;
  name: string;
  mimeType: string;
  parents?: string[];
  trashed?: boolean;
  appProperties?: Record<string, string>;
  permissions?: { type: string; role: string; emailAddress?: string }[];
};
type DocumentInfo = {
  revisionId: string;
  body: { content: { endIndex: number }[] };
  namedRanges?: Record<string, unknown>;
};
export function fingerprint(data: unknown) {
  return createHash("sha256").update(JSON.stringify(data)).digest("hex");
}
function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("Conference Drive verification failed");
}
function safeId(id: string) {
  check(/^[a-zA-Z0-9_-]+$/.test(id));
  return id;
}
async function request<T>(url: string, options: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...options,
    redirect: "error",
    signal: AbortSignal.timeout(20000),
  });
  check(response.ok);
  return (await response.json()) as T;
}
async function authorize() {
  const file = process.env.ADMINBOT_ANNOUNCEMENT_OAUTH_FILE;
  check(file);
  const { client_id, client_secret, refresh_token } = JSON.parse(await readFile(file, "utf8"));
  check(client_id && client_secret && refresh_token);
  const { access_token } = await request<{ access_token: string }>(
    "https://oauth2.googleapis.com/token",
    {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "refresh_token",
        client_id,
        client_secret,
        refresh_token,
      }),
    },
  );
  check(access_token);
  return <T>(url: string, body?: unknown) =>
    request<T>(url, {
      method: body ? "POST" : "GET",
      headers: { Authorization: "Bearer " + access_token, "Content-Type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
}
type Call = Awaited<ReturnType<typeof authorize>>;
function users(file: FileInfo) {
  check(!file.trashed && file.permissions?.length);
  const roles = new Map<string, string>();
  for (const grant of file.permissions) {
    check(grant.type === "user" && grant.emailAddress);
    roles.set(grant.emailAddress.toLowerCase(), grant.role);
  }
  return roles;
}

export async function syncConferenceDrive(plan: AnnouncementPlan) {
  const root = safeId(process.env.ADMINBOT_ANNOUNCEMENT_FOLDER_ID ?? "");
  return reconcileConference(plan, root, await authorize());
}

export async function reconcileConference(plan: AnnouncementPlan, root: string, call: Call) {
  const get = (id: string) => call<FileInfo>(drive + "/" + safeId(id) + "?fields=" + fields);
  const base = await get(root);
  check(base.mimeType === folder);
  const admins = users(base);
  const venueKey = fingerprint(plan.venue.trim().toLowerCase());
  const children = new Map<string, FileInfo[]>();
  async function list(parent: string) {
    const cached = children.get(parent);
    if (cached) return cached;
    const files: FileInfo[] = [];
    let pageToken: string | undefined;
    do {
      const params = new URLSearchParams({
        q: "'" + safeId(parent) + "' in parents and trashed=false",
        fields: "nextPageToken,incompleteSearch,files(" + fields + ")",
        pageSize: "100",
      });
      if (pageToken) params.set("pageToken", pageToken);
      const response = await call<{
        files: FileInfo[];
        nextPageToken?: string;
        incompleteSearch?: boolean;
      }>(drive + "?" + params);
      check(!response.incompleteSearch);
      files.push(...response.files);
      pageToken = response.nextPageToken;
    } while (pageToken);
    children.set(parent, files);
    return files;
  }
  async function ensure(parent: string, key: string, name: string, mimeType: string) {
    const files = await list(parent);
    const matches = files.filter((f) => f.appProperties?.announcement === key || f.name === name);
    check(matches.length <= 1);
    const item =
      matches[0] ??
      (await call<FileInfo>(drive + "?fields=" + fields, {
        name,
        mimeType,
        parents: [parent],
        appProperties: { announcement: key },
      }));
    check(
      item.appProperties?.announcement === key &&
        item.mimeType === mimeType &&
        item.parents?.includes(parent),
    );
    safeId(item.id);
    if (!matches.length) files.push(item);
    return item;
  }
  const validate = (file: FileInfo, editors: string[]) => {
    const grants = users(file);
    for (const [email, role] of grants) {
      check(admins.has(email) || editors.includes(email) || role === "owner");
    }
    return grants;
  };
  const venue = await ensure(root, venueKey, plan.venue + " · Author announcements", folder);
  validate(venue, []);
  const all = [...new Set(plan.papers.flatMap((p) => p.editors))];
  const master = await ensure(
    venue.id,
    "doc-" + venueKey,
    "Jinesis Lab at " + plan.venue + " · Announcement",
    doc,
  );
  validate(master, all);
  const folders: FileInfo[] = [];
  for (const paper of plan.papers) {
    const item = await ensure(venue.id, "paper-" + fingerprint(paper.id), paper.title, folder);
    validate(item, paper.editors);
    folders.push(item);
  }
  const docUrl = docs + master.id;
  const read = () =>
    call<DocumentInfo>(docUrl + "?fields=revisionId,body(content(endIndex)),namedRanges");
  const current = await read();
  const keys = plan.papers.map((p) => "adminbot_" + fingerprint(p.id));
  const existing = Object.keys(current.namedRanges ?? {}).filter((k) => k.startsWith("adminbot_"));
  check(existing.every((k) => keys.includes(k)));
  const start = (current.body.content.at(-1)?.endIndex ?? 0) - 1;
  check(current.revisionId && start >= 1 && (start === 1 || existing.length > 0));
  let text =
    start === 1
      ? "Jinesis Lab at " +
        plan.venue +
        "\n\nFirst and second authors, edit your section together. Check the title, author order and summary. Add the public paper link and X handles. For a separate post, put your draft and figure in your paper folder.\n"
      : "";
  const requests: unknown[] = [];
  let number = existing.length;
  for (const [index, p] of plan.papers.entries()) {
    const name = keys[index]!;
    if (existing.includes(name)) continue;
    const startIndex = start + text.length + 1;
    text += "\n" + ++number + ". " + p.title + "\n";
    const range = { startIndex, endIndex: start + text.length - 1 };
    requests.push(
      { createNamedRange: { name, range: { startIndex, endIndex: startIndex + 1 } } },
      { updateTextStyle: { range, textStyle: { bold: true }, fields: "bold" } },
    );
    text +=
      p.authors.join(", ") +
      "\n" +
      (p.summary || "Add a one-sentence summary here.") +
      "\nPublic paper link and handles  ______\n";
    const link = { url: "https://drive.google.com/drive/folders/" + folders[index]!.id };
    const from = start + text.length;
    text += "Paper folder\n";
    requests.push({
      updateTextStyle: {
        range: { startIndex: from, endIndex: start + text.length - 1 },
        textStyle: { link },
        fields: "link",
      },
    });
  }
  if (text) {
    await call(docUrl + ":batchUpdate", {
      writeControl: { requiredRevisionId: current.revisionId },
      requests: [{ insertText: { location: { index: start }, text } }, ...requests],
    });
    const updated = await read();
    check(keys.every((k) => updated.namedRanges?.[k]));
  }
  async function grant(file: FileInfo, editors: string[]) {
    const fresh = await get(file.id);
    check(
      fresh.parents?.includes(venue.id) &&
        fresh.appProperties?.announcement === file.appProperties?.announcement,
    );
    const roles = validate(fresh, editors);
    for (const emailAddress of editors) {
      const role = roles.get(emailAddress);
      if (role === "owner" || role === "writer") continue;
      check(!role);
      await call(drive + "/" + file.id + "/permissions?sendNotificationEmail=false", {
        type: "user",
        role: "writer",
        emailAddress,
      });
    }
    const after = validate(await get(file.id), editors);
    check(editors.every((address) => ["owner", "writer"].includes(after.get(address) ?? "")));
  }
  for (const [index, paper] of plan.papers.entries()) await grant(folders[index]!, paper.editors);
  await grant(master, all);
  return "https://docs.google.com/document/d/" + master.id + "/edit";
}
