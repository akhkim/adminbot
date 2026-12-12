// A deployment with no maintainer gets its first ones from the host, never from an admin.
import { randomUUID } from "node:crypto";
import { adminBotIsMaintainer } from "../../contracts/actions.js";
import type { AdminBotAuthStore } from "./auth.js";

/**
 * Who gets promoted when the lab has no maintainer and the host has not said otherwise.
 *
 * The three people the maintainer role was rolled out for (PR #700), so the first deploy needs no
 * env change. A deployment that should not promote them sets ADMINBOT_BOOTSTRAP_MAINTAINERS (to
 * other ids, or to "none" to promote nobody).
 */
export const DEFAULT_BOOTSTRAP_MAINTAINER_IDS = [
  "ayush-nangia",
  "andrew-kim",
  "zhijing-jin",
] as const;

/** Unset or blank means the defaults; "none" means promote nobody. */
export function parseBootstrapMaintainerIds(value: string | undefined): string[] {
  const ids = (value ?? "")
    .split(/[\s,]+/u)
    .map((id) => id.trim())
    .filter(Boolean);
  if (ids.length === 0) {
    return [...DEFAULT_BOOTSTRAP_MAINTAINER_IDS];
  }
  if (ids.some((id) => id.toLowerCase() === "none")) {
    return [];
  }
  return [...new Set(ids)];
}

export type MaintainerBootstrapSkip = { id: string; reason: "not_found" | "not_admin" };

export type MaintainerBootstrapResult =
  | { status: "maintainer_exists"; maintainers: string[] }
  | {
      status: "bootstrapped" | "nothing_to_promote";
      promoted: string[];
      skipped: MaintainerBootstrapSkip[];
    };

type BootstrapStore = Pick<AdminBotAuthStore, "listLabMembers" | "saveLabMember" | "recordAudit">;

/**
 * Give a lab with no maintainer its first ones, from a host-controlled allowlist.
 *
 * The maintainer role cannot be granted from inside the app until somebody holds it, and every read
 * hydrates a member from the stored payload (the `privilege_level` column is only an index), so a
 * hand edit of the column does nothing. This runs at startup instead:
 *
 * - It does nothing once any maintainer exists, so it never re-promotes somebody a maintainer has
 *   since demoted, and it is safe to leave configured.
 * - It promotes only allowlisted ids that exist and are currently `admin`. A member, a trial or an
 *   unknown id is skipped: the allowlist confirms an existing admin, it does not create access.
 * - It writes through `saveLabMember`, which keeps the indexed column and the payload together on
 *   SQLite and PostgreSQL alike, and records one audit event naming who was promoted and skipped.
 */
export async function bootstrapMaintainers(
  store: BootstrapStore,
  allowlist: readonly string[],
  now: () => Date = () => new Date(),
): Promise<MaintainerBootstrapResult> {
  const members = await store.listLabMembers();
  const maintainers = members.filter((member) => adminBotIsMaintainer(member.privilege_level));
  if (maintainers.length > 0) {
    return { status: "maintainer_exists", maintainers: maintainers.map((member) => member.id) };
  }
  const byId = new Map(members.map((member) => [member.id, member]));
  const promoted: string[] = [];
  const skipped: MaintainerBootstrapSkip[] = [];
  const at = now().toISOString();
  for (const id of new Set(allowlist)) {
    const member = byId.get(id);
    if (!member) {
      skipped.push({ id, reason: "not_found" });
      continue;
    }
    if (member.privilege_level !== "admin") {
      skipped.push({ id, reason: "not_admin" });
      continue;
    }
    await store.saveLabMember({ ...member, privilege_level: "maintainer", updated_at: at });
    promoted.push(id);
  }
  if (promoted.length === 0) {
    return { status: "nothing_to_promote", promoted, skipped };
  }
  await store.recordAudit({
    id: `aud_${randomUUID()}`,
    timestamp: at,
    type: "lab_member.maintainers_bootstrapped",
    actor: "adminbot",
    details: { promoted, skipped, source: "ADMINBOT_BOOTSTRAP_MAINTAINERS" },
  });
  return { status: "bootstrapped", promoted, skipped };
}
