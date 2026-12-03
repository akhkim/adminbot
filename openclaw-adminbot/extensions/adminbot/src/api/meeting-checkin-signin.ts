// Carries a Control UI sign-in over to the check-in page.
//
// Members sign in on the Control UI, which is another site: it keeps its session in its own
// storage and never sets a cookie here. So "Sign in" on a check-in page goes there and comes back
// with a one-time code (the shape of an OAuth code grant):
//
//   1. GET /m/<token>?signin=1 sets a random state cookie and forwards to the Control UI.
//   2. The Control UI, signed in, asks POST /auth/checkin-code for a code for that meeting and state.
//   3. GET /m/<token>?code=… trades it for a cookie that only check-in pages receive.
//
// The state cookie ties the code to the browser that began, so a link somebody else made cannot
// sign a visitor in as them. The cookie holds the same session the Control UI uses: signing out,
// expiry and revocation there end it here too. Codes live in memory; a restart only means
// pressing "Sign in" again.
import { randomBytes } from "node:crypto";

const CODE_TTL_MS = 60 * 1000;
const MAX_CODES = 1000;
const SECRET = /^[A-Za-z0-9_-]{43}$/u;

export const CHECKIN_SESSION_COOKIE = "adminbot_checkin_session";
export const CHECKIN_STATE_COOKIE = "adminbot_checkin_state";
/** Long enough to type a password on a phone, or to reset one. */
export const CHECKIN_STATE_MAX_AGE_SECONDS = 15 * 60;

export function newCheckinSecret(): string {
  return randomBytes(32).toString("base64url");
}

export function isCheckinSecret(value: unknown): value is string {
  return typeof value === "string" && SECRET.test(value);
}

export function createMeetingCheckinSignin(now: () => number = Date.now) {
  const codes = new Map<
    string,
    { session: string; meeting: string; state: string; expiresAt: number }
  >();
  return {
    issue(grant: { session: string; meeting: string; state: string }): string {
      const time = now();
      for (const [code, entry] of codes) {
        if (entry.expiresAt <= time) {
          codes.delete(code);
        }
      }
      // Only signed-in members add codes, so the oldest going first harms nobody in practice.
      const oldest = codes.keys().next();
      if (codes.size >= MAX_CODES && !oldest.done) {
        codes.delete(oldest.value);
      }
      const code = newCheckinSecret();
      codes.set(code, { ...grant, expiresAt: time + CODE_TTL_MS });
      return code;
    },
    /** The session behind a code, once. Any attempt, right or wrong, uses the code up. */
    redeem(attempt: { code: string; meeting: string; state?: string }): string | undefined {
      const entry = codes.get(attempt.code);
      codes.delete(attempt.code);
      return entry &&
        entry.expiresAt > now() &&
        entry.meeting === attempt.meeting &&
        entry.state === attempt.state
        ? entry.session
        : undefined;
    },
  };
}

export type MeetingCheckinSignin = ReturnType<typeof createMeetingCheckinSignin>;
