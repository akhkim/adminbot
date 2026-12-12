// The maintainer tier's standing invariant: once the lab has a maintainer it always keeps one,
// because only a maintainer can grant the role and the only other way back is a database edit.
import { adminBotIsMaintainer, type AdminBotLabMember } from "./actions.js";

export const LAST_MAINTAINER_REFUSAL =
  "This would leave the lab with no maintainer. Make someone else a maintainer first.";

export const SELF_MAINTAINER_REMOVAL_REFUSAL =
  "A maintainer cannot remove their own maintainer access; another maintainer can.";

/**
 * Whether a change takes the lab from having a maintainer to having none.
 *
 * `removedIds` are records the change deletes or retires; `replacement` is a record it rewrites
 * (its stored version is ignored in favour of this one). A roster that has no maintainer to begin
 * with is not refused here: nothing can make that worse, and the startup bootstrap fills it.
 */
export function leavesNoMaintainer(
  members: readonly AdminBotLabMember[],
  change: { removedIds?: readonly string[]; replacement?: AdminBotLabMember },
): boolean {
  const gone = new Set(change.removedIds ?? []);
  if (change.replacement) {
    gone.add(change.replacement.id);
  }
  const before = members.filter((member) => adminBotIsMaintainer(member.privilege_level));
  if (before.length === 0) {
    return false;
  }
  const remaining = before.filter((member) => !gone.has(member.id)).length;
  const replacementIsMaintainer =
    change.replacement !== undefined && adminBotIsMaintainer(change.replacement.privilege_level);
  return remaining === 0 && !replacementIsMaintainer;
}
