// The checks on a member's 1:1 Drive folder: is it named the way the lab names them, and can the
// head professor edit it.
//
// Pure, so the rules can be read and tested without Google: the service reads the folder and
// hands the answer in, and decides what to do with the verdict.
import { adminBotDriveFileId } from "../../contracts/drive-links.js";

/** One grant on the folder, as drive.permissions.list reports it. */
export type OneOnOneFolderPermission = {
  type: string;
  role: string;
  emailAddress?: string;
};

/**
 * What AdminBot could find out about one folder.
 *
 * `permissions` is absent when the folder opened but its sharing could not be listed. Drive lets
 * only people who can share a file list its grants, so that case is common and is its own answer
 * rather than an empty list, which would read as "shared with nobody".
 */
export type OneOnOneFolderRead =
  | {
      status: "found";
      name: string;
      permissions?: OneOnOneFolderPermission[];
      permissionsError?: string;
      /** Whether the reading account may rename it; absent when Drive did not say. */
      canRename?: boolean;
    }
  | { status: "missing" }
  | { status: "unreadable"; reason: string };

export type OneOnOneFolderReader = ((folderId: string) => Promise<OneOnOneFolderRead>) & {
  /** The Google account the reads run as: the one a member shares the folder with to fix them. */
  account?: string;
};

/** Roles that let a person change the folder's contents. Commenter and reader do not. */
const EDIT_ROLES = new Set(["owner", "organizer", "fileOrganizer", "writer"]);

export type OneOnOneFolderVerdict = {
  /** No link on the profile. The mandatory-fields sweep already chases a blank field. */
  blank: boolean;
  folderId?: string;
  expectedName: string;
  currentName?: string;
  nameOk: boolean;
  nameReason: string;
  editAccessOk: boolean;
  editAccessReason: string;
  /** Whether AdminBot could open the folder at all. */
  readable: boolean;
  /** AdminBot opened the folder but Drive would not show it who the folder is shared with. */
  sharingHidden: boolean;
};

/**
 * The words of a member's name, with any bracketed part (a nickname such as "(Lily)") taken out,
 * so "Yenshan (Lily) Chen" gives ["Yenshan", "Chen"].
 */
function nameWords(memberName: string): string[] {
  return memberName
    .replace(/[([{][^)\]}]*[)\]}]/gu, " ")
    .trim()
    .split(/\s+/u)
    .filter(Boolean);
}

/**
 * The lab's name for a member's folder: the head professor's first name, a dash, and the first two
 * parts of the member's name joined. "Andrew Kim" with Zhijing -> Zhijing-AndrewKim, which is the
 * `Zhijing-StudentName` prototype onboarding copies the folder from. A bracketed nickname is left
 * out: "Yenshan (Lily) Chen" -> Zhijing-YenshanChen.
 */
export function oneOnOneFolderName(memberName: string, ownerFirstName: string): string {
  const parts = nameWords(memberName);
  const owner = ownerFirstName.trim();
  if (parts.length === 0 || !owner) {
    throw new Error("a member name and the head professor's first name are required");
  }
  return `${owner}-${parts.slice(0, 2).join("")}`;
}

/** Lower case, accents dropped, and only letters and digits kept, so spacing and case never matter. */
function nameKey(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
}

/**
 * Whether a folder's name is close enough to the convention to leave alone: the head professor's
 * first name and the member's name, in either order. The member's part is any one of their names
 * (first, middle, last, or a bracketed nickname), that name with the last name, the first two names,
 * or the full name. Case, spaces, dashes and accents are ignored, so "Zhijing-Kim",
 * "zhijing andrew kim", "Zhijing - Andrew" and "Kim-Zhijing" all pass. Anything else is renamed to
 * oneOnOneFolderName().
 */
export function oneOnOneFolderNameAccepted(
  folderName: string,
  memberName: string,
  ownerFirstName: string,
): boolean {
  const owner = nameKey(ownerFirstName);
  const words = nameWords(memberName);
  const nicknames = [...memberName.matchAll(/[([{]([^)\]}]*)[)\]}]/gu)].map((match) => match[1]);
  if (!owner || words.length === 0) {
    return false;
  }
  const last = words.at(-1) ?? "";
  const single = [...words, ...nicknames];
  const accepted = new Set(
    [
      ...single,
      ...single.map((name) => `${name}${last}`),
      words.slice(0, 2).join(""),
      words.join(""),
    ]
      .map(nameKey)
      .filter(Boolean)
      .flatMap((member) => [`${owner}${member}`, `${member}${owner}`]),
  );
  return accepted.has(nameKey(folderName));
}

/** The head professor's first name, which starts every folder name. */
export function firstNameForFolder(fullName: string): string {
  const first = fullName.trim().split(/\s+/u)[0];
  if (!first) {
    throw new Error("the head professor's name is required to build 1:1 folder names");
  }
  return first;
}

export function checkOneOnOneFolder(input: {
  url?: string;
  memberName: string;
  ownerFirstName: string;
  /** Every address the head professor's Google account may appear under, any case. */
  ownerEmails: readonly string[];
  /** Absent when the link could not be parsed, so there was nothing to read. */
  read?: OneOnOneFolderRead;
}): OneOnOneFolderVerdict {
  const expectedName = oneOnOneFolderName(input.memberName, input.ownerFirstName);
  const url = input.url?.trim() ?? "";
  if (!url) {
    const reason = "No 1:1 folder link is on the profile.";
    return {
      blank: true,
      expectedName,
      nameOk: false,
      nameReason: reason,
      editAccessOk: false,
      editAccessReason: reason,
      readable: false,
      sharingHidden: false,
    };
  }
  const folderId = adminBotDriveFileId(url);
  if (!folderId) {
    const reason = "The 1:1 folder link is not a Google Drive link.";
    return {
      blank: false,
      expectedName,
      nameOk: false,
      nameReason: reason,
      editAccessOk: false,
      editAccessReason: reason,
      readable: false,
      sharingHidden: false,
    };
  }
  const read = input.read;
  if (!read || read.status !== "found") {
    // Google answers 404 both for a deleted folder and for one this account cannot see, so the
    // two read the same here: either way nobody has shown that the professor can open it.
    const reason =
      read?.status === "unreadable"
        ? `AdminBot could not open the folder (${read.reason}).`
        : "AdminBot could not open the folder; it may not be shared yet.";
    return {
      blank: false,
      folderId,
      expectedName,
      nameOk: false,
      nameReason: "The name could not be read.",
      editAccessOk: false,
      editAccessReason: reason,
      readable: false,
      sharingHidden: false,
    };
  }
  const currentName = read.name.trim();
  const nameOk = oneOnOneFolderNameAccepted(currentName, input.memberName, input.ownerFirstName);
  const owners = new Set(input.ownerEmails.map((email) => email.trim().toLowerCase()));
  // Her own account only. A link that lets anyone edit would pass a looser test, but this folder
  // holds confidential notes, so an open link is not what the lab is asking for.
  const grant = read.permissions?.find(
    (permission) =>
      (permission.type === "user" || permission.type === "group") &&
      owners.has(permission.emailAddress?.trim().toLowerCase() ?? ""),
  );
  let editAccessOk = false;
  let editAccessReason: string;
  if (!read.permissions) {
    editAccessReason = `AdminBot could not see who the folder is shared with${
      read.permissionsError ? ` (${read.permissionsError})` : ""
    }.`;
  } else if (!grant) {
    editAccessReason = "The folder is not shared with the head professor.";
  } else if (!EDIT_ROLES.has(grant.role)) {
    editAccessReason = `The head professor has ${grant.role} access, not editor.`;
  } else {
    editAccessOk = true;
    editAccessReason = `The head professor has ${grant.role} access.`;
  }
  return {
    blank: false,
    folderId,
    expectedName,
    currentName,
    nameOk,
    nameReason: nameOk
      ? "The folder follows the naming convention."
      : `The folder is called "${currentName}", not "${expectedName}".`,
    editAccessOk,
    editAccessReason,
    readable: true,
    sharingHidden: !read.permissions,
  };
}

/**
 * The words of the nudge: numbered steps a member can follow without knowing Drive. One message
 * names everything left to fix, so a member with a misnamed folder that is also not shared is asked
 * once, not twice.
 *
 * When AdminBot cannot open the folder or see its sharing, the fix is to share it with AdminBot's
 * account: asking only for the professor's access would not clear the warning, and the member may
 * well have given it already. With Editor access AdminBot renames the folder itself, so that
 * message leaves the rename out.
 */
export function oneOnOneFolderNudgeText(input: {
  memberName: string;
  ownerFirstName: string;
  ownerEmail?: string;
  /** The Google account AdminBot reads Drive as. Without it the message cannot ask for access. */
  adminBotEmail?: string;
  url: string;
  verdict: OneOnOneFolderVerdict;
  /** The name still needs fixing by the member: wrong and AdminBot could not rename it. */
  askRename: boolean;
}): { subject: string; message: string } {
  const { verdict, ownerFirstName: owner } = input;
  const first = input.memberName.trim().split(/\s+/u)[0] || "there";
  const ownerAddress = input.ownerEmail ?? owner;
  const subject = `Your 1:1 folder with ${owner}`;
  if (!verdict.folderId) {
    return {
      subject,
      message: [
        `Hi ${first},`,
        "",
        `The 1:1 folder link on your AdminBot profile does not open a Google Drive folder. To fix it:`,
        `1. Open your 1:1 folder with ${owner} in Google Drive.`,
        "2. Copy the link from your browser's address bar.",
        `3. Paste it into the "1:1 folder" field on your AdminBot profile and save.`,
      ].join("\n"),
    };
  }
  const needsAdminBot =
    Boolean(input.adminBotEmail) && (!verdict.readable || verdict.sharingHidden);
  // Without AdminBot's address there is nothing better to ask than the old steps, so ask those.
  const unknownAccess = !verdict.readable || verdict.sharingHidden;
  const addOwner = !verdict.editAccessOk && !needsAdminBot;
  const rename = !needsAdminBot && (input.askRename || (!verdict.readable && !input.adminBotEmail));
  const add = [needsAdminBot ? input.adminBotEmail : undefined, addOwner ? ownerAddress : undefined]
    .filter(Boolean)
    .join(" and ");
  const steps: string[] = [`Open the folder: ${input.url}`];
  if (add) {
    steps.push(
      `Click the folder's name at the top of the page, then click "Share".`,
      `Type ${add}, set the role next to ${add.includes(" and ") ? "them" : "it"} to "Editor", and click "Share" (or "Send").`,
    );
    if (needsAdminBot) {
      steps.push(
        `In the same window, check that ${ownerAddress} is listed as "Editor". If not, add it the same way.`,
      );
    }
  }
  if (rename) {
    steps.push(
      `Click the folder's name at the top of the page, click "Rename", and change it to exactly: ${verdict.expectedName}`,
    );
  }
  const intro = needsAdminBot
    ? `AdminBot cannot ${verdict.readable ? "see who can open" : "open"} your 1:1 folder with ${owner}, so it cannot check it for you. It takes about a minute to fix:`
    : unknownAccess
      ? `AdminBot could not open your 1:1 folder with ${owner}. Please check it:`
      : `Your 1:1 folder with ${owner} needs a quick fix. It takes about a minute:`;
  const after = needsAdminBot
    ? [
        "",
        `AdminBot uses this access only to check the folder's name and sharing, and to rename it to ${verdict.expectedName} if needed.`,
      ]
    : [];
  return {
    subject,
    message: [
      `Hi ${first},`,
      "",
      intro,
      ...steps.map((step, index) => `${index + 1}. ${step}`),
      ...after,
    ].join("\n"),
  };
}
