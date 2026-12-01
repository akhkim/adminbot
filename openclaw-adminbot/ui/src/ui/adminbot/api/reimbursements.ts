// AdminBot client: Reimbursement packets.
//
// Mirrors the service's api/routes/reimbursements.ts. Cut from auth/session.ts, which keeps the session
// lifecycle and the request plumbing every zone shares.
import { authedJson, type AuthResult, calendarFailure } from "../auth/session.ts";

export type ReimbursementSubmitResult =
  | { status: "pending_approval"; proposal_id: string; to: string; reply_to: string }
  | { status: "use_concur"; instructions: string };

/**
 * Ask AdminBot to mail a cleared reimbursement package to the funder's office.
 *
 * Sends the artifacts, the funder, and the claimant the forms name. The recipient and the reply-to
 * are the service's to resolve -- from settings and from the member's own record -- so a browser
 * cannot redirect somebody's financial paperwork by editing a request. Nothing is mailed here: the
 * service queues it for an admin to approve, or, for an internal DCS claimant, returns the Concur
 * steps instead.
 */
export async function submitReimbursementPackage(
  input: {
    funder: "DCS" | "MPI-IS";
    artifacts: Array<{ filename: string; data_base64: string }>;
    submission_proof?: string;
    claimant_name?: string;
    claimant_email?: string;
    claimant_route?: "internal" | "external";
    trip_title?: string;
  },
  sessionToken: string,
  baseUrl: string,
): Promise<AuthResult<ReimbursementSubmitResult>> {
  const result = await authedJson(baseUrl, "/reimbursements/submit", "POST", sessionToken, input);
  if ("unreachable" in result) {
    return { ok: false, kind: "unreachable" };
  }
  if (!result.response.ok) {
    return { ok: false, ...calendarFailure(result.response, result.body) };
  }
  return { ok: true, value: result.body as ReimbursementSubmitResult };
}
