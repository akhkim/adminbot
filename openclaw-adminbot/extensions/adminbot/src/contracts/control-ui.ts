/**
 * Where this deployment's Control UI lives, and the links that have to land on it.
 *
 * The AdminBot service and the Control UI are two different origins: the service answers on
 * :8765 (fronted publicly by a tunnel) and serves the small built-in console at `/adminbot`, while
 * the Control UI is a separate static deployment. The console is deliberately a thin operator
 * surface — it has no way to redeem a password-reset token — so any link that expects a full
 * member flow has to name the Control UI, not whichever origin AdminBot happens to answer on.
 *
 * Resolution order, so a deployment that only ever set the older variable keeps working:
 *   1. ADMINBOT_CONTROL_UI_URL — the Control UI origin, and the one to set when it differs from
 *      the service origin.
 *   2. ADMINBOT_DASHBOARD_URL — the pre-existing "where do emails point" variable.
 *   3. The built-in default below.
 */

export const ADMINBOT_CONTROL_UI_URL_ENV = "ADMINBOT_CONTROL_UI_URL";
export const ADMINBOT_DASHBOARD_URL_ENV = "ADMINBOT_DASHBOARD_URL";

/**
 * The lab has exactly one Control UI deployment, and member links have to land on it. It is the
 * address vercel.json builds the UI for (ADMINBOT_PUBLIC_URL); the old jinesis-admin.vercel.app
 * address is not where members sign in any more.
 */
export const DEFAULT_ADMINBOT_CONTROL_UI_URL = "https://admin.safe.eu";

const stripTrailingSlashes = (value: string): string => value.replace(/\/+$/, "");

/** The Control UI origin this deployment hands out, without a trailing slash. */
export function resolveAdminBotControlUiUrl(env: NodeJS.ProcessEnv = process.env): string {
  const configured =
    env[ADMINBOT_CONTROL_UI_URL_ENV]?.trim() || env[ADMINBOT_DASHBOARD_URL_ENV]?.trim();
  return stripTrailingSlashes(configured || DEFAULT_ADMINBOT_CONTROL_UI_URL);
}

/**
 * Builds the Control UI URL a reset token is redeemed at.
 *
 * The token only — the service origin is deliberately not named here. An earlier version pinned
 * the Control UI back to the issuing AdminBot with an `adminBotUrl` parameter, which meant the
 * service host appeared in every member's inbox. The Control UI already knows which service it
 * talks to (its build declares one, and a member can override it in settings), so the parameter
 * bought nothing for the single-service deployment this lab runs.
 *
 * The trade-off, stated because it is real: a deployment running two AdminBot services would need
 * that pin back, or a token minted by one could land on a Control UI pointed at the other and be
 * rejected. One service, one Control UI — see DEFAULT_ADMINBOT_CONTROL_UI_URL above.
 */
export const ADMINBOT_PASSWORD_RESET_PATH = "/reset-password";

/**
 * Where a member types the code `adminbot auth login` printed, like github.com/login/device. The
 * page is My Profile with the code box already open, so it carries no code of its own: a link
 * someone else sent opens an empty box. `/profile?cliLogin` still opens the same box for links
 * older CLIs printed.
 */
export const ADMINBOT_CLI_DEVICE_PATH = "/device";

export function buildPasswordResetUrl(params: { token: string; controlUiUrl?: string }): string {
  const base = stripTrailingSlashes(params.controlUiUrl?.trim() || DEFAULT_ADMINBOT_CONTROL_UI_URL);
  const query = new URLSearchParams({ passwordReset: params.token });
  // A path of its own rather than the root with a parameter. Both land on the same form -- the
  // Control UI is a single-page app and Vercel rewrites every path to index.html -- but the root
  // spends a beat as the landing page before the token is read, so a member following a reset link
  // watches the marketing page appear, then a sign-in form, then finally the reset form. Naming the
  // destination in the URL also makes the link legible in an inbox: what it does is now readable
  // before it is clicked, which is the one thing a password link should not be coy about.
  return `${base}${ADMINBOT_PASSWORD_RESET_PATH}?${query.toString()}`;
}

/**
 * Where "Sign in" on a meeting check-in page goes, and the parameters the Control UI reads there.
 * The state is the service's own (api/meeting-checkin-signin.ts); the Control UI only hands it back.
 */
export const ADMINBOT_CHECKIN_MEETING_PARAM = "checkin";
export const ADMINBOT_CHECKIN_STATE_PARAM = "checkinState";

export function buildCheckinSignInUrl(params: {
  controlUiUrl: string;
  meeting: string;
  state: string;
}): string {
  const query = new URLSearchParams({
    [ADMINBOT_CHECKIN_MEETING_PARAM]: params.meeting,
    [ADMINBOT_CHECKIN_STATE_PARAM]: params.state,
  });
  return `${stripTrailingSlashes(params.controlUiUrl)}/?${query.toString()}`;
}
