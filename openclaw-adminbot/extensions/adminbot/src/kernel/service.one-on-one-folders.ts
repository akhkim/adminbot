/**
 * The 1:1 folder check (rules in workflows/members/one-on-one-folder.ts).
 *
 * Every full member keeps a Drive folder for their one-on-ones with the head professor. This pass
 * renames a folder that does not follow the lab's naming convention, and nudges the member when
 * the head professor cannot edit it: Slack first, then an email follow-up.
 *
 * A run is a preview unless the caller asks for `live` AND the lab has switched the check on in
 * its settings. A preview reads Drive but changes nothing and sends nothing.
 */
import { randomUUID } from "node:crypto";
import {
  adminBotIsAlumniType,
  isAdminBotFullMember,
  type AdminBotLabMember,
} from "../contracts/actions.js";
import { adminBotDriveFileId } from "../contracts/drive-links.js";
import { adminBotOutreachEmail } from "../contracts/member-outreach-email.js";
import type { AdminBotNudgeLedgerRecord } from "../contracts/paper-cycle.js";
import {
  checkOneOnOneFolder,
  firstNameForFolder,
  oneOnOneFolderNudgeText,
  type OneOnOneFolderRead,
  type OneOnOneFolderReader,
  type OneOnOneFolderVerdict,
} from "../workflows/members/one-on-one-folder.js";
import { isNudgeDue } from "../workflows/papers/paper-slots.js";
import type { AdminBotService, AdminBotServiceStore } from "./service.js";

export const ONE_ON_ONE_FOLDER_POLICY_APPROVER = "system:one-on-one-folder-policy";
const RENAME_ACTION = "drive.rename_folder";
const NUDGE_DOMAIN = "one_on_one_folder";
const DAY_MS = 86_400_000;
// Three days between the Slack DM and the email follow-up, then a week between later reminders.
// The first gap is short because the fix takes a minute; the later ones are long because a member
// who has ignored two messages needs a person, not a third bot message in three days.
const FOLLOW_UP_MS = 3 * DAY_MS;
const REPEAT_MS = 7 * DAY_MS;
// After this many reminders the bot stops; the row still shows in every preview for the admins.
const MAX_NUDGES = 4;

type OneOnOneFolderStore = Pick<
  AdminBotServiceStore,
  | "listLabMembers"
  | "getLabMember"
  | "listNudgeLedger"
  | "saveNudgeLedgerEntry"
  | "listProposalsByType"
  | "recordAudit"
>;

export type OneOnOneFolderAction =
  | "none"
  | "rename"
  | "rename_already_tried"
  | "nudge_slack"
  | "nudge_email"
  | "nudge_not_due"
  | "nudge_limit_reached";

export type OneOnOneFolderRow = {
  member_id: string;
  member_name: string;
  folder_id?: string;
  expected_name: string;
  current_name?: string;
  name_ok: boolean;
  name_reason: string;
  edit_access_ok: boolean;
  edit_access_reason: string;
  /** What this pass did (live) or would do (preview), in order. */
  actions: OneOnOneFolderAction[];
  renamed?: boolean;
  nudged?: "slack" | "email";
  /** Why a live step did not land; the run carries on with the next member. */
  error?: string;
};

export type OneOnOneFolderRunResult = {
  /** True only when the run was allowed to act: asked for live and switched on in settings. */
  live: boolean;
  /** The lab setting, so a preview can say why it stayed a preview. */
  enabled: boolean;
  rows: OneOnOneFolderRow[];
  /** Members passed over before any Drive read, with why. */
  skipped: Array<{ member_id: string; reason: string }>;
  /** Members whose rename or nudge did not land. Retried by the next run. */
  failed: Array<{ member_id: string; reason: string }>;
  /** Why the run could not check anybody, such as no head professor in the settings. */
  error?: string;
};

export type OneOnOneFolderRunOptions = {
  actor: string;
  live: boolean;
  reader: OneOnOneFolderReader;
  /** Limit the pass to these members, as the profile-save hook does. */
  memberIds?: readonly string[];
  now?: Date;
};

/** The head professor's addresses and first name, or why the check cannot run without them. */
function headProfessor(
  service: AdminBotService,
  store: OneOnOneFolderStore,
): { member: AdminBotLabMember; firstName: string; emails: string[] } | { error: string } {
  const settings = service.getSettings();
  const id = settings.ok ? settings.payload.head_professor_member_id?.trim() : undefined;
  const member = id ? store.getLabMember(id) : undefined;
  if (!member) {
    return { error: "no head professor is set in the lab settings" };
  }
  if (!member.name?.trim()) {
    return { error: "the head professor has no name on file to build folder names from" };
  }
  const emails = [member.email, member.correspondence_email, member.calendar_email]
    .map((email) => email?.trim().toLowerCase())
    .filter((email): email is string => Boolean(email));
  if (emails.length === 0) {
    // Without an address there is nothing to compare the folder's sharing against, and "not
    // shared with her" would then be said to every member.
    return { error: "the head professor has no email address on file" };
  }
  return { member, firstName: firstNameForFolder(member.name), emails: [...new Set(emails)] };
}

export async function runOneOnOneFolderCheck(
  service: AdminBotService,
  store: OneOnOneFolderStore,
  options: OneOnOneFolderRunOptions,
): Promise<OneOnOneFolderRunResult> {
  const settings = service.getSettings();
  const enabled = settings.ok && settings.payload.one_on_one_folder_check_enabled === true;
  const live = options.live && enabled;
  const now = options.now ?? new Date();
  const result: OneOnOneFolderRunResult = { live, enabled, rows: [], skipped: [], failed: [] };
  const head = headProfessor(service, store);
  if ("error" in head) {
    return { ...result, error: head.error };
  }
  const wanted = options.memberIds ? new Set(options.memberIds) : undefined;
  const ledger = new Map(
    store
      .listNudgeLedger(NUDGE_DOMAIN)
      .map((entry) => [`${entry.member_id}\u0000${entry.subject_id}`, entry] as const),
  );
  for (const member of store.listLabMembers()) {
    if (wanted && !wanted.has(member.id)) {
      continue;
    }
    if (member.id === head.member.id) {
      continue;
    }
    if (!isAdminBotFullMember(member) || adminBotIsAlumniType(member.member_type)) {
      if (wanted) {
        result.skipped.push({ member_id: member.id, reason: "not a current full member" });
      }
      continue;
    }
    const url = member.one_on_one_folder_url?.trim();
    if (!url) {
      // A blank field is the mandatory-fields sweep's to chase; two bots asking for one link is
      // one too many.
      result.skipped.push({ member_id: member.id, reason: "no 1:1 folder link on the profile" });
      continue;
    }
    if (!member.name?.trim()) {
      result.skipped.push({ member_id: member.id, reason: "no name on the profile" });
      continue;
    }
    try {
      const row = await checkMember(service, store, {
        member,
        url,
        head,
        reader: options.reader,
        ledger,
        live,
        actor: options.actor,
        now,
      });
      result.rows.push(row);
      if (row.error) {
        result.failed.push({ member_id: member.id, reason: row.error });
      }
    } catch (error) {
      result.failed.push({
        member_id: member.id,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return result;
}

async function checkMember(
  service: AdminBotService,
  store: OneOnOneFolderStore,
  input: {
    member: AdminBotLabMember;
    url: string;
    head: { member: AdminBotLabMember; firstName: string; emails: string[] };
    reader: OneOnOneFolderReader;
    ledger: Map<string, AdminBotNudgeLedgerRecord>;
    live: boolean;
    actor: string;
    now: Date;
  },
): Promise<OneOnOneFolderRow> {
  const { member, url, head, live, now } = input;
  const folderId = adminBotDriveFileId(url);
  let read: OneOnOneFolderRead | undefined;
  if (folderId) {
    try {
      read = await input.reader(folderId);
    } catch (error) {
      // A reader that throws is the same answer as one that says it could not read: the folder
      // is not known to be shared, so it is never passed as OK.
      read = {
        status: "unreadable" as const,
        reason: error instanceof Error ? error.message : String(error),
      };
    }
  }
  const verdict: OneOnOneFolderVerdict = checkOneOnOneFolder({
    url,
    memberName: member.name,
    ownerFirstName: head.firstName,
    ownerEmails: head.emails,
    ...(read ? { read } : {}),
  });
  const row: OneOnOneFolderRow = {
    member_id: member.id,
    member_name: member.name,
    ...(verdict.folderId ? { folder_id: verdict.folderId } : {}),
    expected_name: verdict.expectedName,
    ...(verdict.currentName !== undefined ? { current_name: verdict.currentName } : {}),
    name_ok: verdict.nameOk,
    name_reason: verdict.nameReason,
    edit_access_ok: verdict.editAccessOk,
    edit_access_reason: verdict.editAccessReason,
    actions: [],
  };
  const errors: string[] = [];

  // The name. Only a folder AdminBot could open has a name to fix; an unreadable one is an access
  // problem first, and the nudge below asks the member for both.
  let askRename = false;
  if (verdict.readable && !verdict.nameOk && verdict.folderId) {
    const key = `one-on-one-folder:rename:${verdict.folderId}:${verdict.currentName ?? ""}`;
    const tried = store
      .listProposalsByType(RENAME_ACTION)
      .some((proposal) => proposal.idempotency_key === key);
    if (read?.status === "found" && read.canRename === false) {
      // Drive already said this account cannot edit the folder, so a proposal would only fail.
      askRename = true;
    } else if (tried) {
      // This exact rename has been attempted before and the folder still has the old name: it
      // failed, or the member renamed it back. Either way, asking the member is what is left.
      row.actions.push("rename_already_tried");
      askRename = true;
    } else {
      row.actions.push("rename");
      if (live) {
        const renamed = await renameFolder(service, {
          key,
          member,
          folderId: verdict.folderId,
          from: verdict.currentName ?? "",
          to: verdict.expectedName,
        });
        row.renamed = renamed.ok;
        if (!renamed.ok) {
          // Most often the bot account has view access only. The member can still do it.
          askRename = true;
          errors.push(`rename failed: ${renamed.reason}`);
        }
      }
    }
  }

  // The nudge. Sent when the head professor cannot edit the folder, or when the name is still
  // wrong after AdminBot tried; one message covers whatever is left.
  const subjectId = verdict.folderId ?? `member:${member.id}`;
  const ledgerKey = `${member.id}\u0000${subjectId}`;
  const entry = input.ledger.get(ledgerKey);
  const needsNudge = !verdict.editAccessOk || askRename;
  if (!needsNudge) {
    if (live && entry && entry.nudge_count > 0) {
      // Fixed. Start the ladder over, so a folder that breaks again later gets Slack first.
      const reset = { domain: NUDGE_DOMAIN, subject_id: subjectId, member_id: member.id } as const;
      store.saveNudgeLedgerEntry({ ...reset, nudge_count: 0 });
      input.ledger.set(ledgerKey, { ...reset, nudge_count: 0 });
    }
    if (row.actions.length === 0) {
      row.actions.push("none");
    }
  } else {
    const count = entry?.nudge_count ?? 0;
    const channel = nudgeChannel(member, count);
    if (count >= MAX_NUDGES) {
      row.actions.push("nudge_limit_reached");
    } else if (!isNudgeDue(entry, now, count <= 1 ? FOLLOW_UP_MS : REPEAT_MS)) {
      row.actions.push("nudge_not_due");
    } else {
      row.actions.push(channel === "slack" ? "nudge_slack" : "nudge_email");
      if (live) {
        const text = oneOnOneFolderNudgeText({
          memberName: member.name,
          ownerFirstName: head.firstName,
          ownerEmail: head.member.email?.trim() || head.emails[0],
          ...(input.reader.account ? { adminBotEmail: input.reader.account } : {}),
          url,
          verdict,
          askRename,
        });
        const sent = await service.sendMemberNudge(
          {
            channel,
            recipient_member_ids: [member.id],
            message: text.message,
            ...(channel === "email" ? { subject: text.subject } : {}),
            title: text.subject,
            kind: "nudge",
            tab: "profile",
            important: true,
          },
          input.actor,
          { dedupePortalNotification: true },
        );
        const reached =
          sent.ok &&
          (sent.payload.deliveries ?? []).some(
            (delivery) => delivery.outcome === "executed" || delivery.outcome === "unknown",
          );
        if (reached) {
          row.nudged = channel;
          const next = {
            domain: NUDGE_DOMAIN,
            subject_id: subjectId,
            member_id: member.id,
            last_nudged_at: now.toISOString(),
            nudge_count: count + 1,
          } as const;
          store.saveNudgeLedgerEntry(next);
          input.ledger.set(ledgerKey, next);
        } else {
          // Not stamped, so the next run tries again rather than counting a send that never left.
          errors.push(
            `nudge not sent: ${
              sent.ok
                ? (sent.payload.skipped[0]?.reason ??
                  sent.payload.deliveries?.[0]?.reason ??
                  "no delivery")
                : sent.error.message
            }`,
          );
        }
      }
    }
  }
  if (errors.length > 0) {
    row.error = errors.join("; ");
  }
  if (live && (row.renamed !== undefined || row.nudged || row.error)) {
    // The folder link stays out of the audit row: it is a confidential field, and the audit log is
    // read by more people than the profile is. The folder id is enough to find it again.
    store.recordAudit({
      id: `aud_${randomUUID()}`,
      timestamp: now.toISOString(),
      type: "members.one_on_one_folder_checked",
      actor: input.actor,
      details: {
        member_id: member.id,
        ...(verdict.folderId ? { folder_id: verdict.folderId } : {}),
        name_ok: verdict.nameOk,
        edit_access_ok: verdict.editAccessOk,
        ...(row.renamed !== undefined ? { renamed: row.renamed } : {}),
        ...(row.nudged ? { nudged: row.nudged } : {}),
        ...(row.error ? { error: row.error } : {}),
      },
    });
  }
  return row;
}

/**
 * Slack for the first reminder and email for the follow-up, alternating after that. A member with
 * only one channel on file gets that one every time.
 */
function nudgeChannel(member: AdminBotLabMember, count: number): "slack" | "email" {
  const hasSlack = Boolean(member.slack_user_id?.trim());
  const hasEmail = Boolean(adminBotOutreachEmail(member));
  if (!hasSlack) {
    return "email";
  }
  if (!hasEmail) {
    return "slack";
  }
  return count % 2 === 0 ? "slack" : "email";
}

async function renameFolder(
  service: AdminBotService,
  input: { key: string; member: AdminBotLabMember; folderId: string; from: string; to: string },
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const proposed = service.createProposal({
    type: RENAME_ACTION,
    summary: `Rename ${input.member.name}'s 1:1 folder to "${input.to}"`,
    target: {
      service: "drive",
      target: input.folderId,
      recipientMemberId: input.member.id,
    },
    proposed_payload: { file_id: input.folderId, name: input.to, previous_name: input.from },
    rationale:
      "1:1 folders follow the lab's naming convention so the head professor can find them.",
    undo_plan: `Rename the folder back to "${input.from}" in Google Drive.`,
    idempotency_key: input.key,
  });
  if (!proposed.ok) {
    return { ok: false, reason: proposed.error.message };
  }
  const approved = service.approve(proposed.payload.id, {
    payload_hash: proposed.payload.payload_hash,
    approver_role: "admin",
    approver_id: ONE_ON_ONE_FOLDER_POLICY_APPROVER,
    note: "Standing policy: 1:1 folders are renamed to the lab's naming convention.",
  });
  if (!approved.ok) {
    return { ok: false, reason: approved.error.message };
  }
  const executed = await service.execute(proposed.payload.id, {
    dry_run: false,
    idempotency_key: input.key,
  });
  if (!executed.ok) {
    return { ok: false, reason: executed.error.message };
  }
  if (executed.payload.status !== "executed") {
    return {
      ok: false,
      reason: executed.payload.not_delivered_reason ?? `rename was ${executed.payload.status}`,
    };
  }
  return { ok: true };
}
