// The step-by-step reimbursement prep: the shapes the service stores and the page renders.
//
// A claim is the member's own record of one trip, built one step at a time and saved after each
// change, so somebody who stops at the hotel step comes back to the hotel step. Nothing here is a
// new rule: every check a step shows is a rule from reimbursement-rules.ts, a required form field,
// one element of a hotel folio (R1.2 split into what the folio must show), or a reason the finance
// office gave for sending a past receipt back.
import type {
  AdminBotReimbursementEvidence,
  AdminBotReimbursementFunder,
  AdminBotReimbursementSeverity,
} from "./reimbursement-rules.js";

export const REIMBURSEMENT_STEP_IDS = [
  "funder",
  "trip",
  "claimant",
  "flights",
  "hotel",
  "transport",
  "meals",
  "registration",
  "documents",
  "review",
] as const;
export type ReimbursementStepId = (typeof REIMBURSEMENT_STEP_IDS)[number];

export const REIMBURSEMENT_EXPENSE_CATEGORIES = [
  "flights",
  "hotel",
  "transport",
  "meals",
  "registration",
] as const;
export type ReimbursementExpenseCategory = (typeof REIMBURSEMENT_EXPENSE_CATEGORIES)[number];

export function isReimbursementStepId(value: unknown): value is ReimbursementStepId {
  return (REIMBURSEMENT_STEP_IDS as readonly unknown[]).includes(value);
}

export function isReimbursementExpenseCategory(
  value: unknown,
): value is ReimbursementExpenseCategory {
  return (REIMBURSEMENT_EXPENSE_CATEGORIES as readonly unknown[]).includes(value);
}

/** Free-text fields on a claim. The first nine are the ones the forms generator requires. */
export const REIMBURSEMENT_CLAIM_FIELDS = [
  "claimant_name",
  "claimant_email",
  "claimant_address",
  "claimant_title",
  "trip_title",
  "trip_dates",
  "trip_location",
  "purpose",
  "currency",
  "trip_end_date",
  "non_reimbursable_items",
  "director_cap_amount",
  /** DCS internal claimants only: the Concur report reference they email to the finance office. */
  "concur_report_reference",
  "dcs_region",
] as const;
export type ReimbursementClaimField = (typeof REIMBURSEMENT_CLAIM_FIELDS)[number];

type BooleanKeys<T> = { [K in keyof T]-?: NonNullable<T[K]> extends boolean ? K : never }[keyof T];

/**
 * The evidence flags a member answers yes or no to. The `claims_*` flags that follow from which
 * expenses are on the claim are not here, so a member cannot say "no hotel" and list one.
 * `accommodation_folio_attached` is not here either -- it is set only when every hotel receipt
 * shows everything a folio must (see hotel-receipt.ts), never by a single tick. Nor are the flags
 * read off the expense lines themselves: local transport and its pickup/drop-off, separately
 * claimed lodging, and whether a missing-receipt form is in use.
 */
export type ReimbursementAnswerFlag = Exclude<
  BooleanKeys<AdminBotReimbursementEvidence>,
  | "claims_accommodation"
  | "claims_air_or_rail"
  | "claims_meals_or_hospitality"
  | "claims_registration"
  | "accommodation_folio_attached"
  | "claims_local_transport"
  | "transport_locations_given"
  | "separate_lodging_claimed"
  | "uses_missing_receipt_form"
>;

/** DCS only: claimant status is independent of the requested currency. */
export type ReimbursementClaimantRoute = "internal" | "external";

/**
 * Where a finished claim stands with the lab admin. Submitting asks an admin to look; nothing goes
 * to finance until an admin approves, and the member then sends the email themselves.
 */
export type ReimbursementSubmission = {
  status: "pending" | "approved" | "returned";
  submitted_at: string;
  decided_at?: string;
  decided_by?: string;
  /** The admin's reason when they send a claim back. */
  note?: string;
};

/** What a hotel receipt shows, element by element. Absent means not shown. */
export type HotelReceiptFacts = {
  /** Issued by the hotel itself, not Booking.com, Expedia, a travel agent or a card statement. */
  issued_by_hotel?: boolean;
  /** The check-out folio or final invoice, not a booking or reservation confirmation. */
  final_folio?: boolean;
  guest_name?: boolean;
  /** Check-in and check-out dates. */
  stay_dates?: boolean;
  /** One line per night with that night's rate. */
  nightly_rates_itemized?: boolean;
  taxes_shown?: boolean;
  /** Paid in full: a payment line and a zero balance. */
  paid_in_full?: boolean;
};

export type ReimbursementClaimExpense = {
  id: string;
  category: ReimbursementExpenseCategory;
  /** ISO date of the transaction. */
  date: string;
  description: string;
  amount: number;
  currency: string;
  /** The file name the member will attach to the email, so the summary can list it. */
  receipt_name: string;
  /** The receipt shows this amount and this date (R1.4). */
  receipt_shows_amount_and_date?: boolean;
  /** The member has no receipt for this line (DCS: covered only by a signed missing-receipt form). */
  receipt_missing?: boolean;
  /** Local transport lines (DCS R-DCS.13): where the ride started and ended. */
  pickup?: string;
  dropoff?: string;
  /** Hotel lines only: what the folio shows, and optionally its pasted text for the scanner. */
  hotel?: { facts: HotelReceiptFacts; text?: string };
};

export type ReimbursementClaim = {
  id: string;
  member_id: string;
  created_at: string;
  updated_at: string;
  funder?: AdminBotReimbursementFunder;
  /** DCS only. Unset until the member answers; the claim cannot move on without it. */
  claimant_route?: ReimbursementClaimantRoute;
  fields: Partial<Record<ReimbursementClaimField, string>>;
  answers: Partial<Record<ReimbursementAnswerFlag, boolean>>;
  expenses: ReimbursementClaimExpense[];
  /** Warnings the member has read and accepted, and past return reasons they checked, by item key. */
  acknowledged: Record<string, boolean>;
  /** The member's note for a check they cannot meet, by item key. Goes to the finance office. */
  justifications: Record<string, string>;
  /** Steps the member has said are correct. A later edit to a step takes it off this list. */
  confirmed: ReimbursementStepId[];
  current_step: ReimbursementStepId;
  finished_at?: string;
  submission?: ReimbursementSubmission;
};

export type ReimbursementStepItemKind = "field" | "question" | "rule" | "receipt" | "returned";

/** One check on one step, and where it stands. */
export type ReimbursementStepItem = {
  /** Stable across saves, so a justification stays attached to the check it explains. */
  key: string;
  kind: ReimbursementStepItemKind;
  rule_id?: string;
  severity: AdminBotReimbursementSeverity;
  title: string;
  detail: string;
  remedy: string;
  unrecoverable?: boolean;
  /** The yes/no answer that clears this item, when one does. */
  answer?: ReimbursementAnswerFlag;
  /** The claim field that clears this item ("funder" for the funder choice). */
  field?: ReimbursementClaimField | "funder" | "claimant_route";
  /** The expense line this item is about. */
  expense_id?: string;
  /**
   * Whether a written justification may stand in for meeting the check. A missing name or an
   * unanswered question has to be fixed; a rule the member cannot meet can be explained.
   */
  justifiable: boolean;
  /** A warning the member may accept and move on from. Blockers never are. */
  acknowledgeable: boolean;
  acknowledged?: boolean;
  passes: boolean;
  justification?: string;
  /** Passes, is explained, or is an accepted warning. A step confirms only when all are resolved. */
  resolved: boolean;
};

/**
 * One save from the page. Every part is optional; `expenses` replaces the list. An answer of
 * `null` clears it back to unanswered, and an empty justification removes it.
 */
export type ReimbursementClaimPatch = {
  funder?: AdminBotReimbursementFunder | null;
  claimant_route?: ReimbursementClaimantRoute | null;
  fields?: Partial<Record<ReimbursementClaimField, string>>;
  answers?: Partial<Record<ReimbursementAnswerFlag, boolean | null>>;
  expenses?: ReimbursementClaimExpense[];
  acknowledged?: Record<string, boolean>;
  justifications?: Record<string, string>;
  current_step?: ReimbursementStepId;
};

export type ReimbursementStepEvaluation = {
  step: ReimbursementStepId;
  items: ReimbursementStepItem[];
  can_confirm: boolean;
};

/** A receipt the finance office accepted, kept as a reference for one category. */
export type ReimbursementApprovedExample = {
  id: string;
  category: ReimbursementExpenseCategory;
  title: string;
  /** Why this receipt passes, in the uploader's words. Optional. */
  note?: string;
  filename: string;
  content_type: "application/pdf" | "image/png" | "image/jpeg";
  size_bytes: number;
  uploaded_by: string;
  uploaded_at: string;
};

/** A reason the finance office gave for sending a receipt back. Shown as a check on its step. */
export type ReimbursementReturnReason = {
  id: string;
  category: ReimbursementExpenseCategory;
  reason: string;
  recorded_by: string;
  recorded_at: string;
};

export type ReimbursementUsageEventKind =
  | "claim_started"
  | "step_reached"
  | "step_confirmed"
  | "claim_finished"
  | "draft_opened";

export type ReimbursementUsageEvent = {
  member_id: string;
  member_name: string;
  claim_id: string;
  kind: ReimbursementUsageEventKind;
  step?: ReimbursementStepId;
  at: string;
};

export type ReimbursementUsageRow = {
  member_id: string;
  member_name: string;
  claims_started: number;
  claims_finished: number;
  drafts_opened: number;
  /** The furthest step any of this member's open claims reached. */
  furthest_step?: ReimbursementStepId;
  last_seen_at: string;
};

export type ReimbursementUsageReport = {
  members: ReimbursementUsageRow[];
  /** Claims that reached each step, in step order: the drop-off is the fall between two. */
  funnel: Array<{ step: ReimbursementStepId; claims: number }>;
  claims_started: number;
  claims_finished: number;
  drafts_opened: number;
};

export type ReimbursementStepsConfig = {
  /** Where the Gmail draft is addressed. Blank until an admin sets it; nothing is hardcoded. */
  finance_email: string;
};

/** One line of the member's claim list. */
export type ReimbursementClaimSummary = {
  id: string;
  title: string;
  current_step: ReimbursementStepId;
  confirmed_steps: number;
  updated_at: string;
  finished_at?: string;
  submission?: ReimbursementSubmission["status"];
};

/** One finished claim waiting for an admin, as the admin queue lists it. */
export type ReimbursementQueueEntry = {
  id: string;
  title: string;
  member_id: string;
  claimant_name: string;
  funder?: AdminBotReimbursementFunder;
  claimant_route?: ReimbursementClaimantRoute;
  submitted_at: string;
};

export type ReimbursementStepsOverview = {
  claims: ReimbursementClaimSummary[];
  /** Admins only: submitted claims waiting for a decision. */
  queue?: ReimbursementQueueEntry[];
  /** Whether an admin has set the finance address the draft goes to. */
  finance_email_set: boolean;
  admin: boolean;
};

/** The email to finance as the member will open it. Built on the server, never sent by it. */
export type ReimbursementEmailDraftView = {
  to: string;
  subject: string;
  summary: string;
  body: string;
  shortened: boolean;
  gmail_url: string;
  mailto_url: string;
  attachments: string[];
};

/** Everything one claim's pages need, in one read. */
export type ReimbursementClaimView = {
  claim: ReimbursementClaim;
  evaluations: ReimbursementStepEvaluation[];
  /** Metadata only; each file is fetched when opened. */
  examples: ReimbursementApprovedExample[];
  draft: ReimbursementEmailDraftView;
  justifications: Array<{
    step: ReimbursementStepId;
    check: string;
    rule_id?: string;
    text: string;
  }>;
};

/**
 * The answer to "Is this correct?". A refusal is not an error: the view comes back either way, so
 * the page redraws the step with whatever still blocks it.
 */
export type ReimbursementConfirmResult = {
  confirmed: boolean;
  view: ReimbursementClaimView;
};

export type ReimbursementLibrary = {
  examples: ReimbursementApprovedExample[];
  return_reasons: ReimbursementReturnReason[];
  config: ReimbursementStepsConfig;
};

/**
 * Wording of the internal vs external claimant rule, shared by the step page and the check.
 *
 * TODO(policy): wording pending confirmation from Jazmin with Giselda. The rule: anyone the
 * university hires (a University of Toronto employee on UofT payroll) is internal; everyone else
 * is external. People with a cs.toronto account may not know which they are, so the hint sends
 * them to check payroll or ask the lab admin.
 */
export const CLAIMANT_ROUTE_RULE =
  "Internal means the university hires you: you are paid through University of Toronto payroll, whatever your role (master's, PhD or undergraduate student, research assistant, postdoc or staff). If your affiliation or payroll status is unclear, check with DCS Finance before choosing.";
export const CLAIMANT_ROUTE_HINT =
  "Having a cs.toronto account does not tell you which you are. Check whether you are on UofT payroll, or ask the lab admin.";

/** Requested payout currency, never the currency of an individual receipt. */
export function dcsRoute(status?: ReimbursementClaimantRoute, currency?: string, region?: string) {
  const code = currency?.trim().toUpperCase();
  if (!code || (!/^[A-Z]{3}$/u.test(code) && code !== "OTHER")) {
    return "ask";
  }
  if (status === "internal") {
    return code === "CAD" ? "concur" : code === "USD" ? "cheque" : "ask";
  }
  if (status === "external") {
    if (region === "outside") {
      return code === "CAD" || code === "USD" ? "wire-or-cheque" : "wire";
    }
    if (region === "ca-us" && code === "USD") {
      return "cheque";
    }
  }
  return "ask";
}

export function claimRoute(claim: ReimbursementClaim) {
  return claim.funder === "DCS"
    ? dcsRoute(claim.claimant_route, claim.fields.currency, claim.fields.dcs_region)
    : "standard";
}

export const CONCUR_STEPS = [
  "In Concur, add your DCS Finance reviewer as a report preparation delegate with all required access.",
  "Complete the header with a title, short description and research purpose. Upload original itemized receipts showing payment and method.",
  "Before submitting, email Finance the report reference and purpose for delegate review. Reply in the same thread with corrections.",
  "Wait for the ready notification. Then sign in and submit the report yourself. The Chair’s office reviews it before supervisor approval and payment processing.",
] as const;

/** Resolve the choice only after the claimant selects a payment method. */
export function filingMethod(claim: ReimbursementClaim) {
  const route = claimRoute(claim);
  if (route !== "wire-or-cheque" || claim.answers.payment_by_wire === undefined) {
    return route;
  }
  return claim.answers.payment_by_wire ? "wire" : "cheque";
}
