import { ADMINBOT_CHECKIN_PAGE_MARK } from "../contracts/meeting-checkins.js";

const PROBE_TIMEOUT_MS = 10_000;

/**
 * Whether an address answers with AdminBot's check-in page to somebody who is not signed in.
 *
 * Asked before a link goes into an invite: a page behind a login, or not deployed yet, would send
 * every guest to an error. Redirects are not followed, because a login wall answers with one.
 */
export async function probeCheckinPage(
  url: string,
  fetchPage: typeof fetch = fetch,
): Promise<boolean> {
  try {
    const response = await fetchPage(url, {
      redirect: "manual",
      credentials: "omit",
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    return response.status === 200 && (await response.text()).includes(ADMINBOT_CHECKIN_PAGE_MARK);
  } catch {
    return false;
  }
}
