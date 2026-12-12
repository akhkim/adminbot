// Somebody pressed "Sign in" on a meeting check-in page. That page lives on the AdminBot service,
// another site, so this one hands its sign-in over with a one-time code and sends them back. The
// service side, and why it takes this shape, is in extensions/adminbot/src/api/meeting-checkin-signin.ts.
import type { UiSettings } from "../../storage.ts";
import { memberAuthHeaders } from "../api/device-clock.ts";
import { loadStoredMemberSession, resolveAdminBotBaseUrl } from "./session.ts";

export type CheckinReturn = { meeting: string; state: string };

export type CheckinReturnHost = {
  settings: UiSettings;
  checkinReturn?: CheckinReturn | null;
};

/**
 * Sends a signed-in member back to the meeting they came from. False means they are staying here:
 * nobody came from a meeting, or there is no working sign-in to take back yet.
 */
export async function returnToCheckin(host: CheckinReturnHost): Promise<boolean> {
  const target = host.checkinReturn;
  const stored = loadStoredMemberSession();
  if (!target || !stored) {
    return false;
  }
  const baseUrl = resolveAdminBotBaseUrl(host.settings);
  let response: Response;
  try {
    response = await fetch(`${baseUrl}/auth/checkin-code`, {
      method: "POST",
      signal: AbortSignal.timeout(5000),
      credentials: "omit",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        // An admin looking at the lab as somebody else is still the one at the meeting.
        ...memberAuthHeaders(stored.impersonator?.sessionToken ?? stored.sessionToken),
      },
      body: JSON.stringify(target),
    });
  } catch {
    // The check-in page is on the same service, so going there would only show a browser error.
    return false;
  }
  if (response.status === 401) {
    // An expired sign-in. The gate is about to ask for a new one, and that brings them back here.
    return false;
  }
  const body = response.ok
    ? ((await response.json().catch(() => null)) as { path?: unknown } | null)
    : null;
  const meeting = `/m/${encodeURIComponent(target.meeting)}`;
  const path =
    typeof body?.path === "string" && body.path.startsWith(`${meeting}?`)
      ? body.path
      : // The page explains what happened and still offers checking in as a guest.
        `${meeting}?signin=failed`;
  host.checkinReturn = null;
  // Replace, so Back from the meeting does not land here and bounce straight to it again.
  window.location.replace(`${baseUrl}${path}`);
  return true;
}
