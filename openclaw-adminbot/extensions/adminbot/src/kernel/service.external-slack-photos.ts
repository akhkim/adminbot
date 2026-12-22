/**
 * Applies an external Slack photo plan (workflows/members/external-slack-photos.ts) to the store.
 * Writes go through upsertLabMember as an `import`, like the daily roster sync's.
 */
import type {
  AdminBotAuditEvent,
  AdminBotLabMember,
  AdminBotLabMemberInput,
} from "../contracts/actions.js";
import type { AdminBotWriteOrigin } from "../workflows/members/adoption.js";
import {
  planExternalSlackPhotos,
  type ExternalSlackPhotoPlan,
  type ExternalSlackRead,
  type ExternalSlackUserReader,
} from "../workflows/members/external-slack-photos.js";
import type { AdminBotServiceResponse } from "./service.js";

export type ExternalSlackPhotoPorts = {
  listLabMembers(): AdminBotLabMember[];
  upsertLabMember(
    member: AdminBotLabMemberInput,
    origin: AdminBotWriteOrigin,
  ): AdminBotServiceResponse<AdminBotLabMember>;
  recordAudit(event: Omit<AdminBotAuditEvent, "id" | "timestamp">): void;
};

export type ExternalSlackPhotoOptions = {
  actor: string;
  dryRun?: boolean;
  placeholderIds?: ReadonlySet<string>;
};

export type ExternalSlackPhotoReport = ExternalSlackPhotoPlan &
  Pick<ExternalSlackRead, "failed_channels" | "failed_users"> & {
    external_users: number;
    updated: number;
    failed: { member_id: string; reason: string }[];
    dry_run: boolean;
  };

export async function runExternalSlackPhotoSync(
  ports: ExternalSlackPhotoPorts,
  read: ExternalSlackUserReader,
  options: ExternalSlackPhotoOptions,
): Promise<AdminBotServiceResponse<ExternalSlackPhotoReport>> {
  const linkedIds = ports.listLabMembers().flatMap((member) => {
    const id = member.slack_user_id?.trim();
    return id ? [id] : [];
  });
  const { users, failed_channels, failed_users } = await read(linkedIds);
  // Listed again: the read takes minutes, and a photo a member chose meanwhile must win.
  const members = ports.listLabMembers();
  const plan = planExternalSlackPhotos({
    users,
    members,
    ...(options.placeholderIds ? { placeholderIds: options.placeholderIds } : {}),
  });
  const names = new Map(members.map((member) => [member.id, member.name]));
  const failed: ExternalSlackPhotoReport["failed"] = [];
  let updated = 0;
  if (!options.dryRun) {
    for (const { member_id, avatar_url } of plan.updates) {
      const saved = ports.upsertLabMember(
        { id: member_id, name: names.get(member_id) ?? "", avatar_url },
        { source: "import", actor: options.actor },
      );
      if (saved.ok) {
        updated += 1;
      } else {
        failed.push({ member_id, reason: saved.error.message });
      }
    }
  }
  ports.recordAudit({
    type: "external_slack_photos.completed",
    actor: options.actor,
    details: {
      external_users: users.length,
      planned: plan.updates.length,
      updated,
      unchanged: plan.unchanged,
      no_photo: plan.no_photo,
      kept_own_photo: plan.kept_own_photo,
      unmatched: plan.unmatched,
      skipped: plan.skipped,
      ambiguous: plan.ambiguous.length,
      failed: failed.length,
      failed_channels: failed_channels.length,
      failed_users: failed_users.length,
      dry_run: options.dryRun === true,
    },
  });
  return {
    ok: true,
    status: 200,
    payload: {
      ...plan,
      external_users: users.length,
      updated,
      failed,
      failed_channels,
      failed_users,
      dry_run: options.dryRun === true,
    },
  };
}
