import { ADMINBOT_CHECKIN_PAGE_MARK } from "../contracts/meeting-checkins.js";

const PROBE_TIMEOUT_MS = 10_000;

/**
 * Whether an address answers with AdminBot's check-in page to somebody who is not signed in.
 *
 * Asked before a link goes into an invite: a page behind a login, or not deployed yet, would send
 * every guest to an error. Redirects are not followed, because a login wall answers with one.
 *
 * Cloudflare shows its bot challenge to requests from a data-centre address, which is where the
 * host itself runs, while members' browsers are let through. A challenge (`cf-mitigated:
 * challenge`) therefore says nothing about what a member would see. When one answers and the
 * service's own address is known, the same path is asked of the service directly, again as a
 * guest: the page must be there and must not need a sign-in. Any other refusal is still a no.
 */
export async function probeCheckinPage(
  url: string,
  fetchPage: typeof fetch = fetch,
  localOrigin?: string,
): Promise<boolean> {
  const answer = await askAsGuest(url, fetchPage);
  if (answer === "page") {
    return true;
  }
  if (answer !== "challenge" || !localOrigin) {
    return false;
  }
  const { pathname } = new URL(url);
  return (await askAsGuest(new URL(pathname, localOrigin).toString(), fetchPage)) === "page";
}

async function askAsGuest(
  url: string,
  fetchPage: typeof fetch,
): Promise<"page" | "challenge" | "other"> {
  try {
    const response = await fetchPage(url, {
      redirect: "manual",
      credentials: "omit",
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    if (response.status === 200) {
      return (await response.text()).includes(ADMINBOT_CHECKIN_PAGE_MARK) ? "page" : "other";
    }
    return response.headers.get("cf-mitigated")?.trim().toLowerCase() === "challenge"
      ? "challenge"
      : "other";
  } catch {
    return "other";
  }
}
