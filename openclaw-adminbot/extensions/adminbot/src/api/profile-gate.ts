import type { AdminBotLabMember } from "../contracts/actions.js";
import { requiresProfileCompletion } from "../contracts/profile-completion.js";

/**
 * Incomplete members can repair their own profile, never another member's record.
 *
 * `isImpersonating` lifts the lock for a "view as" session. The gate exists to make a member
 * complete their own profile on their own login before they use the app; an admin viewing the lab
 * as that member is not that member and is already re-validated as an admin on every request, so
 * holding them to the viewed member's unfinished profile only blanked every page of the person they
 * were trying to inspect. It grants nothing new: admin-only routes stay privilege-checked against
 * the viewed member, and credential changes stay refused while impersonating.
 */
export function isBlockedByProfile(
  member: AdminBotLabMember,
  method: string | undefined,
  pathname: string,
  isImpersonating: boolean,
): boolean {
  // A view-as session is the admin, not the viewed member, so the viewed member's own
  // profile-completion lock does not apply to it.
  if (isImpersonating || !requiresProfileCompletion(member)) return false;
  if (method === "GET" && pathname === "/lab/members/self") return false;
  if (method === "POST" && pathname === "/profile/openreview/export") return false;
  if (method === "POST" && pathname === "/profile/openreview/connect") return false;
  if (method === "POST" && pathname === "/drive/check-edit-access") return false;
  // Somebody stuck on the profile form is exactly who an error report should still reach us from.
  if (method === "POST" && pathname === "/ui/errors") return false;
  // A new member's first screen is the profile form; they must still see the practice banner and
  // be able to switch practice off (or on) from there.
  if ((method === "GET" || method === "PUT") && pathname === "/me/practice") return false;
  if (method === "PUT" && pathname === `/lab/members/${encodeURIComponent(member.id)}`)
    return false;
  return true;
}

/**
 * The one write a practising member really makes: completing their own unfinished profile. Without
 * it a new member in practice mode would be locked on the profile form for good (the profile gate
 * allows only this write, the practice gate refuses every write). It is the member's own onboarding
 * data, not a send, so it is applied like any other profile save. Once the profile is complete,
 * edits to it are practice writes again.
 */
export function isOwnProfileCompletion(
  member: AdminBotLabMember,
  method: string | undefined,
  pathname: string,
): boolean {
  return (
    requiresProfileCompletion(member) &&
    method === "PUT" &&
    pathname === `/lab/members/${encodeURIComponent(member.id)}`
  );
}
