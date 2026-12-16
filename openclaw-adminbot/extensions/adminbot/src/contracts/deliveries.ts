// Delivery records: one row per outbound Slack or email send, keyed on the action id.
//
// The execution ledger says whether AdminBot's side of a send finished; it cannot say whether a
// send that raised mid-flight reached anybody. A delivery record keeps every attempt, the
// provider's own proof (Slack channel + ts, Gmail message/thread id, RFC Message-ID) and, for an
// outcome nobody could read, whether it has been checked against the provider since.

export type AdminBotDeliveryChannel = "slack" | "email";

/**
 * - `sending`: an attempt is running.
 * - `delivered`: the provider returned an id, or a check found the message there.
 * - `retrying`: the last attempt failed; `next_attempt_at` says when the retry pass may try again.
 * - `failed`: refused or not delivered, and no retry will help (kill switch, bad payload).
 * - `gave_up`: every attempt failed, or a lost outcome could not be checked. Needs a person.
 */
export type AdminBotDeliveryStatus = "sending" | "delivered" | "retrying" | "failed" | "gave_up";

export type AdminBotDeliveryAttempt = {
  at: string;
  outcome:
    | "delivered"
    | "failed"
    | "unknown"
    | "not_delivered"
    | "verified_sent"
    | "verified_absent";
  error?: string;
};

/** What the provider said about the message. Every field is the provider's own id. */
export type AdminBotDeliveryProof = {
  slack_channel?: string;
  slack_ts?: string;
  /** Built from channel + ts; Slack redirects it to the message for anyone in the workspace. */
  slack_permalink?: string;
  gmail_message_id?: string;
  gmail_thread_id?: string;
  rfc_message_id?: string;
};

export type AdminBotDelivery = {
  action_id: string;
  action_type: string;
  channel: AdminBotDeliveryChannel;
  member_id?: string;
  /** Slack user / channel id, or the email address. */
  recipient: string;
  status: AdminBotDeliveryStatus;
  attempt_count: number;
  attempts: AdminBotDeliveryAttempt[];
  last_error?: string;
  /**
   * Set while the last failure may have reached the recipient (a timeout, a killed process). The
   * retry pass checks the provider before it sends again, and never resends while this stands.
   */
  needs_check?: boolean;
  next_attempt_at?: string;
  proof?: AdminBotDeliveryProof;
  created_at: string;
  updated_at: string;
};

export type AdminBotDeliveryFilter = {
  member_id?: string;
  channel?: AdminBotDeliveryChannel;
  status?: AdminBotDeliveryStatus;
  /** ISO date or time; records updated at or after it. */
  since?: string;
  limit?: number;
};

/** What one retry pass did (the server runs it on its own timer). */
export type AdminBotDeliveryRetryRun = {
  checked: number;
  retried: string[];
  delivered: string[];
  verified_sent: string[];
  gave_up: string[];
  still_retrying: string[];
};
